import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson, AiError } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { NO_HYPE, briefText } from '@/lib/growth';
import { fail, readJson, str } from '@/lib/http';
import { webSearch } from '@/lib/search';
import { hn, reddit, INTENT } from '@/lib/community';
import { normalizeUrl, safeFetch } from '@/lib/site';
import { discoverCompetitors, serverDeps } from '@/lib/competitors';
import { googleAccess } from '@/lib/google';
import { gscState, readSearchConsole, performanceUrl } from '@/lib/cmo/gsc';
import { findingsSummary } from '@/lib/cmo/seo';
import { appendSources, sourcesFromTool, type Source } from './sources';

type Call = { name: string; args?: Record<string, unknown> };
type McpCatalog = { url: string; title?: string; tools: { name: string; description?: string; destructive?: boolean }[] };
type Ctx = { name?: string; category?: string; domain?: string; brief?: string };
const TOOLS = `TOOLS you can call (live data; use them instead of guessing whenever the user asks about competitors, the market, threads, links, rankings or their site):
- web_search {"q": string} — live web results
- find_competitors {"name"?: string, "category"?: string} — searches the web, resolves real company domains and verifies their homepages; returns verified competitors with their real domains
- community_search {"query": string, "days"?: number} — recent Reddit + Hacker News threads
- backlink_search {"topic": string} — guest-post, resource-page, listicle and directory opportunities
- read_site {"url": string} — fetch a page (title, description, headings, text excerpt)
- search_console {} — the user's connected Google Search Console, last 28 days vs the previous 28: top queries/pages, clicks, impressions, CTR, striking-distance queries and pages losing impressions. Use this whenever the user asks what to write next, which queries/pages matter, or about their search traffic. If Google is not connected it returns a fix instead of data, so never invent numbers.
To call tools, return ONLY {"tool_calls":[{"name":..., "args":{...}}]} (max 3). After you get TOOL RESULTS, answer normally and cite URLs from them.`;
const clip = (x: unknown, n = 3500) => JSON.stringify(x).slice(0, n);
type ToolOut = { text: string; result?: unknown };
async function runTool(c: Call, brief: Ctx): Promise<ToolOut> {
  const a = c.args ?? {}; const s = (k: string, n = 200) => str(a[k], n);
  try {
    if (c.name === 'web_search') { const result = await webSearch(s('q') || brief.name || '', 8); return { text: clip(result), result }; }
    if (c.name === 'find_competitors') {
      const r = await discoverCompetitors({ name: s('name') || brief.name || '', category: s('category') || brief.category || '', domain: brief.domain || '', brief: brief.brief }, await serverDeps());
      const result = { source: r.source, verified: r.verified, checked: r.checked, checkedSites: r.candidates, note: r.note, competitors: r.competitors.map(x => ({ name: x.name, domain: x.domain, why: x.why, verified: x.verified })) };
      return { text: clip(result, 6000), result }; }
    if (c.name === 'community_search') { const q = s('query') || brief.name || ''; const d = Math.min(365, Math.max(1, Number(a.days) || 30));
      const [h, r] = await Promise.allSettled([hn(q, d), reddit(q, d)]); const result = [...(h.status === 'fulfilled' ? h.value : []), ...(r.status === 'fulfilled' ? r.value : [])].map(x => ({ src: x.community, title: x.title, url: x.url, intent: INTENT.test(`${x.title} ${x.text}`), at: x.createdAt.slice(0, 10) }));
      const sorted = result.sort((x, y) => Number(y.intent) - Number(x.intent)).slice(0, 20);
      return { text: clip(sorted), result: sorted }; }
    if (c.name === 'backlink_search') { const t = s('topic') || brief.category || brief.name || '';
      const result = (await Promise.all([`"${t}" "write for us"`, `${t} intitle:resources`, `best ${t} tools`, `${t} "submit your tool"`].map(q => webSearch(q, 6).catch(() => [])))).flat(); return { text: clip(result, 5000), result }; }
    if (c.name === 'search_console') {
      const state = await gscState(brief.domain || '');
      const unavailable = { connected: false, configured: state.configured, fix: state.fix, connectUrl: state.fix ? '/app?view=integrations' : undefined };
      if (!state.configured || !state.connected || !state.site) return { text: clip(unavailable, 1200), result: unavailable };
      const token = await googleAccess(); if (!token) return { text: clip(unavailable, 1200), result: unavailable };
      const rep = await readSearchConsole(token, state.site);
      const result = { connected: true, site: state.site, source: performanceUrl(state.site), range: rep.range, totals: rep.findings.totals, previous: rep.findings.previous, deltas: rep.findings.deltas,
        topQueries: rep.findings.topQueries, topPages: rep.findings.topPages, striking: rep.findings.striking, losingPages: rep.findings.losingPages, quickWins: rep.findings.quickWins };
      return { text: clip(`${findingsSummary(rep.findings)}

Source: ${performanceUrl(state.site)}`, 6000), result };
    }
    if (c.name === 'read_site') { const { res, url } = await safeFetch(normalizeUrl(s('url', 300)), 10000); const html = (await res.text()).slice(0, 800_000);
      const txt = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      const result = { url: url.toString(), status: res.status, title: html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim(), text: txt.slice(0, 2500) };
      return { text: clip(result), result }; }
    return { text: `unknown tool ${c.name}` };
  } catch (e) { return { text: `error: ${e instanceof Error ? e.message : String(e)}` }; }
}
export const runtime = 'nodejs';
export const maxDuration = 120;
const KINDS = 'build|ad|post|article|campaign|tab';
const TABS = 'strategy,crawl,visibility,competitors,community,articles,campaign,listing,voice,calendar,influencers,backlinks,analytics,report,ugc,tools,meta';
/** AI CMO chat. Grounded in the user's documents, memories, skills and settings. Returns a reply plus optional one-click actions. */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-12).map((m: { role?: string; content?: string }) => `${m.role === 'user' ? 'USER' : 'CMO'}: ${str(m.content, 3000)}`);
  if (!msgs.length) return fail(400, 'Say something first.');
  const limited = await consumeQuota(actor, 30, 'chat'); if (limited) return limited;
  const pr = (b.product && typeof b.product === 'object' ? b.product : {}) as Record<string, unknown>;
  const mcpCatalog: McpCatalog[] = (Array.isArray(b.mcp) ? b.mcp : []).slice(0, 5).map((m: Record<string, unknown>) => ({
    url: str(m.url, 500), title: str(m.title, 100),
    tools: (Array.isArray(m.tools) ? m.tools : []).slice(0, 30).map((t: Record<string, unknown>) => ({ name: str(t.name, 128), description: str(t.description, 200), destructive: t.destructive === true })).filter(t => t.name),
  })).filter(m => m.url && m.tools.length);
  const mcpPrompt = mcpCatalog.length ? `\nUSER MCP TOOLS (allowlisted by the user; you may PROPOSE a call, the user confirms before anything runs — never claim it ran):\n${mcpCatalog.map(m => `${m.title || m.url} (${m.url}): ${m.tools.map(t => `${t.name}${t.destructive ? ' [destructive]' : ''} — ${t.description || ''}`).join('; ')}`).join('\n')}\nTo propose, add "mcp_calls":[{"url":server url,"tool":name,"args":{...},"why":"one line"}] (max 2) to your JSON reply and explain in reply that confirmation is needed.` : '';
  try {
    const ask = (extra: string) => chat({ json: true, temperature: 0.5, maxTokens: 1800,
      system: `You are the user's AI CMO inside Ikarvo. ${NO_HYPE} Ground every answer in the CONTEXT; if something is missing, say which document or connection would fix it. You never publish or send anything; you propose actions the user clicks. Saved agent RESULTS in the context are what the user's agents already found; use them and refer to them.\n${TOOLS}${mcpPrompt}
For paid social, the "meta" tab runs real Meta (Facebook/Instagram) ads: AI audience targeting resolved via Meta's targeting search, reach estimates, Ad Studio videos as creatives, campaigns created PAUSED, insights (spend, reach, CTR, CPA) and optimisation advice. Suggest it with kind "tab", tab "meta" when the user asks about ads; launching always needs their explicit confirmation there.
Language: ${str(b.language, 40) || 'English'}. Address the user as ${str(b.callMe, 50) || 'you'}${str(b.role, 100) ? ` (${str(b.role, 100)})` : ''}.
Return strict JSON: {"reply": markdown string, "actions": [{"label": string, "kind": "${KINDS}", "prompt"?: string, "angle"?: string, "text"?: string, "channel"?: string, "topic"?: string, "goal"?: string, "tab"?: one of ${TABS}}] (0-3 items, only when genuinely useful), "suggestions": [3 short follow-up questions], "memory": string|null (one durable fact about the user/business worth remembering, else null)}`,
      user: `CONTEXT\nBrief:\n${briefText(b.brief)}\n\nDocuments (${str(b.focus, 100) ? `user pointed at: ${str(b.focus, 100)}` : 'all'}):\n${briefText(b.docs).slice(0, 9000)}\n\nMemories:\n${briefText(b.memories).slice(0, 2000)}\nSkills:\n${briefText(b.skills).slice(0, 3000)}\nAgent settings:\n${briefText(b.agents).slice(0, 1500)}\nRESULTS (saved agent output):\n${briefText(b.results).slice(0, 5000)}\nAbout the user: ${str(b.about, 3000)}\nProduct: ${str(pr.name, 100)} | category: ${str(pr.category, 100)} | site: ${str(pr.url, 200)}\n\nCONVERSATION\n${msgs.join('\n')}${extra}` });
    const bp: Ctx = { name: str(pr.name, 100), category: str(pr.category, 100), domain: str(pr.url, 300), brief: briefText(b.brief) };
    // Obvious live-data questions run their tools up front, so answers never fall back to generic advice.
    const last = String((Array.isArray(b.messages) ? b.messages : []).slice(-1)[0]?.content ?? '').slice(0, 300);
    const auto: Call[] = [];
    if (/competitor|rival|alternative|versus|\bvs\.?\b|compare|comparison|\blandscape\b|market\s*(landscape|map|share|research|analysis)|who (?:else )?(?:is|are) (?:out there|competing)/i.test(last)) auto.push({ name: 'find_competitors', args: {} });
    if (/reddit|hacker ?news|\bhn\b|thread|communit|forum|where .*(customer|user)s?/i.test(last)) auto.push({ name: 'community_search', args: { query: bp.category || bp.name } });
    if (/backlink|guest post|link building|directories|listicle/i.test(last)) auto.push({ name: 'backlink_search', args: { topic: bp.category || bp.name } });
    if (/my (site|website|homepage|landing)/i.test(last) && str(pr.url, 300)) auto.push({ name: 'read_site', args: { url: str(pr.url, 300) } });
    if (/search console|\bgsc\b|striking distance|what should (?:i|we|you) write|what (?:should|to) write|top (?:queries|keywords|pages)|my (?:search )?(?:traffic|clicks|impressions)|impressions? (?:are|went|dropped|down)|(?:pages?|queries) (?:losing|lost)/i.test(last)) auto.push({ name: 'search_console', args: {} });
    let content = '', model = ''; const used: { name: string; args?: unknown }[] = []; const sources: Source[] = []; let extra = '';
    if (!auto.length) ({ content, model } = await ask(''));
    for (let round = 0; round < 2; round++) {
      let calls: Call[] = []; if (round === 0 && auto.length) calls = auto; else try { calls = (parseJson<{ tool_calls?: Call[] }>(content).tool_calls ?? []).filter(c => c && typeof c.name === 'string').slice(0, 3); } catch { break; }
      if (!calls.length) break;
      const out = await Promise.all(calls.map(c => runTool(c, bp))); used.push(...calls.map(c => ({ name: c.name, args: c.args })));
      calls.forEach((c, i) => sources.push(...sourcesFromTool(c.name, out[i].result)));
      extra += `\n\nTOOL RESULTS (round ${round + 1}):\n${calls.map((c, i) => `${c.name} ${JSON.stringify(c.args ?? {})} =>\n${out[i].text}`).join('\n\n')}\n\nNow ${round === 1 ? 'you MUST give the final answer JSON (no tool_calls)' : 'answer, or call more tools if truly needed'}.`;
      ({ content, model } = await ask(extra));
    }
    const r = parseJson<{ reply?: unknown; tool_calls?: unknown }>(content);
    const reply = (typeof r.reply === 'string' ? r.reply : '').trim() || 'I gathered the data but could not summarise it. Please ask again.';
    // Ground answers: if the model forgot citations, append the tool URLs deterministically (replies already citing 2+ URLs stay untouched).
    const grounded = sources.length ? appendSources(reply, sources, bp.domain) : reply;
    const rawMcp = (r as { mcp_calls?: unknown }).mcp_calls;
    const pendingMcp = (Array.isArray(rawMcp) ? rawMcp : []).slice(0, 2).flatMap((c: Record<string, unknown>) => {
      const url = str(c?.url, 500), tool = str(c?.tool, 128);
      const server = mcpCatalog.find(m => m.url === url && m.tools.some(t => t.name === tool));
      if (!server) return [];
      const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) && JSON.stringify(c.args).length <= 8000 ? c.args : {};
      return [{ url, tool, args, why: str(c.why, 200), destructive: server.tools.find(t => t.name === tool)?.destructive === true, title: server.title || url }];
    });
    delete r.tool_calls; delete (r as { mcp_calls?: unknown }).mcp_calls;
    return NextResponse.json({ ...r, reply: grounded, tools: used, model, pendingMcp });
  } catch (e) { await refund(actor, 'chat'); const err = e instanceof AiError ? e : new AiError(String(e)); return fail(err.status, err.message, err.status === 503 ? ['AI_API_KEY'] : undefined); }
}

import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { refund } from '@/lib/credits';
import { auditSite, type Audit } from '@/lib/site';
import { crawlSite, type CrawlReport } from '@/lib/crawl';
import { aiProvider } from '@/lib/aiprovider';
import { chatJson } from '@/lib/ai';
import { fail, readJson, str } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 180;

/**
 * GEO/AEO audit + plan for an existing company's website.
 *
 * Evidence first, opinion second: the score and the fix list are derived deterministically from
 * the live site (homepage audit + sitemap crawl: robots/AI-crawler access, sitemap, llms.txt,
 * JSON-LD schema, canonical/OG, indexable text, thin/duplicate pages) and, when the client sends
 * it, the latest AI-visibility run (mention share, citation share, who gets cited instead).
 * The optional AI pass only prioritises that evidence into a 30/60/90 plan; if no provider is
 * configured (or it fails) the deterministic plan is returned unchanged and nothing is charged.
 *
 * Honesty contract: readiness is a proxy for crawlability/entity clarity/citability. It is not a
 * ranking, and no action here guarantees a mention or citation in ChatGPT, Perplexity, Gemini,
 * Google AI, Copilot/Bing or Claude. Measurement is per-engine, same prompts, over time.
 */
type Action = { id: string; title: string; why: string; evidence: string; effort: 'S' | 'M' | 'L'; impact: 'high' | 'medium' | 'low'; horizon: 'now' | '30d' | '60-90d'; tab: string; deliverable: string };
type Vis = { share?: number; citedShare?: number | null; grounded?: boolean; checkedAt?: string; results?: { prompt?: string; mentioned?: boolean; citations?: string[]; competitors?: { name: string; mentioned: boolean }[] }[] };

const arr = (x: unknown, max: number, len: number) => (Array.isArray(x) ? x : []).map(v => str(v, len)).filter(Boolean).slice(0, max);
const hostOf = (u: string) => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return ''; } };

function category(id: string, label: string, checks: { label: string; ok: boolean; detail: string }[]) {
  const score = checks.length ? Math.round(checks.reduce((a, c) => a + (c.ok ? 1 : 0), 0) / checks.length * 100) : 0;
  return { id, label, score, checks };
}

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const url = str(b.url ?? b.domain, 500);
  if (!url) return NextResponse.json({ error: 'Enter the existing company website URL.', code: 'url_required', field: 'url', hint: 'GEO/AEO starts from the live site: we read the homepage, robots.txt, sitemap.xml, llms.txt and crawled pages. Nothing is changed on the site.', canRun: false }, { status: 400 });
  const brand = str(b.brand ?? b.name, 80);
  const categoryName = str(b.category, 120);
  const competitors = arr(b.competitors, 8, 60);
  const keywords = arr(b.keywords, 12, 80);
  const brief = str(b.brief, 4000);
  const vis = (b.visibility && typeof b.visibility === 'object' ? b.visibility : null) as Vis | null;

  let audit: Audit; let crawl: CrawlReport | null = null; const notes: string[] = [];
  try { audit = await auditSite(url); } catch (e) { return fail(422, `Could not read that site: ${e instanceof Error ? e.message : e}`); }
  try { crawl = await crawlSite(audit.url, 15); } catch (e) { notes.push(`Site crawl skipped (${e instanceof Error ? e.message : e}); scoring uses the homepage audit only.`); }

  const check = (id: string) => audit.checks.find(c => c.id === id);
  const ok = (id: string) => check(id)?.status === 'pass';
  const pages = crawl?.pages ?? [];
  const schemaPages = pages.filter(p => p.hasSchema).length;
  const thinPages = pages.filter(p => p.words < 150 && p.status < 400);
  const noindexPages = pages.filter(p => p.noindex);
  const dupIssues = (crawl?.siteIssues ?? []).filter(i => i.code.startsWith('dup-'));
  const name = brand || audit.page.title.split(/[|\-–—:]/)[0].trim() || hostOf(audit.url);
  const domain = hostOf(audit.url);

  const categories = [
    category('crawlability', 'Crawlability (can AI/search crawlers read you?)', [
      { label: 'Homepage responds over HTTPS', ok: ok('status') && ok('https'), detail: `${check('status')?.detail ?? ''} · ${check('https')?.detail ?? ''}` },
      { label: 'robots.txt present', ok: ok('robots'), detail: check('robots')?.detail ?? '' },
      { label: 'AI search crawlers not blocked', ok: ok('aibots'), detail: check('aibots')?.detail ?? '' },
      { label: 'sitemap.xml present', ok: ok('sitemap') || (crawl?.sitemapUrls ?? 0) > 0, detail: crawl ? `${crawl.sitemapUrls} sitemap URLs, discovered by ${crawl.discoveredBy}` : check('sitemap')?.detail ?? '' },
      { label: 'No crawled page set to noindex', ok: noindexPages.length === 0, detail: noindexPages.length ? noindexPages.map(p => p.url).slice(0, 3).join(', ') : `${pages.length} pages crawled` },
      { label: 'Fast enough server response', ok: ok('speed'), detail: check('speed')?.detail ?? '' },
    ]),
    category('entity', 'Entity clarity (can an engine tell who you are?)', [
      { label: 'JSON-LD structured data on homepage', ok: ok('schema'), detail: check('schema')?.detail ?? '' },
      { label: 'Schema across crawled pages', ok: pages.length > 0 && schemaPages >= Math.ceil(pages.length / 2), detail: `${schemaPages}/${pages.length} crawled pages carry JSON-LD` },
      { label: 'Clear title + meta description', ok: ok('title') && ok('desc'), detail: `${check('title')?.detail ?? ''} · ${check('desc')?.detail ?? ''}` },
      { label: 'Exactly one H1 naming the offer', ok: ok('h1'), detail: check('h1')?.detail ?? '' },
      { label: 'Canonical URL set', ok: ok('canonical'), detail: check('canonical')?.detail ?? '' },
      { label: 'Open Graph identity (og:title + og:image)', ok: ok('og'), detail: check('og')?.detail ?? '' },
    ]),
    category('answerability', 'Answerability / AEO (is there a quotable answer?)', [
      { label: 'Enough indexable text on homepage', ok: ok('words'), detail: check('words')?.detail ?? '' },
      { label: 'Few thin/client-rendered pages', ok: pages.length > 0 && thinPages.length <= Math.floor(pages.length / 4), detail: `${thinPages.length}/${pages.length} crawled pages under 150 words in HTML` },
      { label: 'No duplicate titles/descriptions', ok: dupIssues.length === 0, detail: dupIssues.map(i => i.message).join('; ') || 'None found in crawl' },
      { label: 'Question-style headings to answer', ok: audit.page.h2.some(h => /\?|^(what|how|why|which|when|who)\b/i.test(h)), detail: audit.page.h2.slice(0, 4).join(' · ') || 'No H2s found on homepage' },
    ]),
    category('citability', 'Citability (is there a stable source to cite?)', [
      { label: '/llms.txt for AI assistants', ok: ok('llms'), detail: check('llms')?.detail ?? '' },
      { label: 'Key pages discoverable (sitemap depth)', ok: (crawl?.sitemapUrls ?? 0) >= 5 || pages.length >= 5, detail: `${crawl?.sitemapUrls ?? 0} sitemap URLs · ${pages.length} pages crawled` },
      { label: 'Pages have titles/descriptions to quote', ok: pages.length > 0 && pages.filter(p => p.title && p.description).length >= Math.ceil(pages.length / 2), detail: `${pages.filter(p => p.title && p.description).length}/${pages.length} crawled pages have both` },
      ...(vis ? [{ label: 'Latest visibility run cites your domain', ok: (vis.citedShare ?? 0) > 0, detail: vis.citedShare == null ? 'Plain (memory) run: no citations measured yet — run search-grounded mode' : `${Math.round(vis.citedShare * 100)}% of grounded answers cited ${domain}` }] : []),
    ]),
  ];
  const score = Math.round(categories.reduce((a, c) => a + c.score, 0) / categories.length);

  // ---- Deterministic fix list, each tied to evidence actually observed. ----
  const actions: Action[] = [];
  const add = (a: Action) => actions.push(a);
  if (!ok('aibots')) add({ id: 'unblock-ai-search', title: 'Allow AI search crawlers in robots.txt', why: 'A blocked search crawler cannot fetch your pages to cite them. Training crawlers are a separate choice — decide them separately.', evidence: check('aibots')?.detail ?? 'robots.txt blocks an AI crawler', effort: 'S', impact: 'high', horizon: 'now', tab: 'crawl', deliverable: 'robots.txt allowing OAI-SearchBot, PerplexityBot and Claude-SearchBot (keep GPTBot/ClaudeBot/CCBot blocked if you do not want training use); Google-Extended is your call.' });
  if (!ok('llms')) add({ id: 'llms-txt', title: 'Publish /llms.txt', why: 'Gives assistants a concise, crawlable map of who you are and which pages matter. Optional and unproven as a ranking factor — cheap, so do it, but do not expect miracles.', evidence: 'No usable /llms.txt found', effort: 'S', impact: 'medium', horizon: 'now', tab: 'crawl', deliverable: 'The llms.txt draft in artifacts below, deployed at the site root (or via the SEO-fix PR).' });
  if (!ok('schema') || schemaPages < Math.ceil(pages.length / 2)) add({ id: 'schema', title: 'Add Organization + WebSite + FAQ JSON-LD', why: 'Structured data states your entity, offer and answers in machine-readable form instead of leaving engines to guess.', evidence: `${schemaPages}/${pages.length} crawled pages carry JSON-LD`, effort: 'M', impact: 'high', horizon: 'now', tab: 'crawl', deliverable: 'The JSON-LD draft in artifacts (facts only from your live site; fill the marked TODO answers), on the homepage and key pages.' });
  if (!ok('sitemap') && !(crawl?.sitemapUrls)) add({ id: 'sitemap', title: 'Publish sitemap.xml and reference it in robots.txt', why: 'Engines cannot cite pages they never discover.', evidence: 'No sitemap found via robots.txt or /sitemap.xml', effort: 'S', impact: 'high', horizon: 'now', tab: 'crawl', deliverable: 'sitemap.xml covering every public page (SEO-fix PR can generate it from the crawl).' });
  if (noindexPages.length) add({ id: 'noindex', title: 'Remove accidental noindex', why: 'noindex pages are excluded from search and AI answers.', evidence: noindexPages.map(p => p.url).slice(0, 3).join(', '), effort: 'S', impact: 'high', horizon: 'now', tab: 'crawl', deliverable: 'noindex removed from the listed pages (or a written reason each one stays hidden).' });
  if (!ok('words') || thinPages.length > Math.floor(pages.length / 4)) add({ id: 'answer-pages', title: 'Write answer-first pages for buyer questions', why: 'Engines quote pages that answer the question directly, early, with specifics. Thin or client-rendered pages give them nothing to quote.', evidence: `${check('words')?.detail ?? ''} · ${thinPages.length}/${pages.length} crawled pages thin`, effort: 'L', impact: 'high', horizon: '30d', tab: 'articles', deliverable: 'One answer-first page per tracked prompt below: direct answer in the first paragraph, comparison table, FAQ schema, named proof.' });
  if (dupIssues.length) add({ id: 'duplicates', title: 'Fix duplicate titles/descriptions', why: 'Duplicates blur which page is the canonical answer.', evidence: dupIssues.map(i => i.message).join('; '), effort: 'M', impact: 'medium', horizon: '30d', tab: 'crawl', deliverable: 'Unique title + meta description per crawled page.' });
  if (!ok('canonical') || !ok('og')) add({ id: 'identity-tags', title: 'Set canonical + Open Graph identity tags', why: 'Stable canonical URLs and OG identity stop citations landing on duplicates or blank previews.', evidence: `canonical: ${check('canonical')?.detail ?? ''} · og: ${check('og')?.detail ?? ''}`, effort: 'S', impact: 'medium', horizon: 'now', tab: 'crawl', deliverable: 'Canonical link and og:title/og:description/og:image on homepage and key pages.' });
  if (competitors.length) add({ id: 'comparison-pages', title: `Publish honest comparison pages vs ${competitors.slice(0, 3).join(', ')}`, why: '"Alternatives to X" is where assistants name competitors instead of you; a fair comparison page is the citable source for that answer.', evidence: `Competitors tracked: ${competitors.join(', ')}`, effort: 'M', impact: 'high', horizon: '30d', tab: 'articles', deliverable: 'One comparison page per top competitor: where they win, where you win, pricing, FAQ schema. No invented claims.' });
  add({ id: 'citations', title: 'Earn third-party citations', why: 'Engines lean on sources they already trust: directories, review sites, communities and publications in your category. Your own site alone rarely wins the answer.', evidence: vis?.results?.length ? `Cited instead of you: ${[...new Set(vis.results.flatMap(r => r.citations ?? []).map(hostOf).filter(h => h && h !== domain))].slice(0, 6).join(', ') || 'none recorded'}` : 'No citation baseline yet — run search-grounded visibility first', effort: 'L', impact: 'high', horizon: '60-90d', tab: 'backlinks', deliverable: 'Listings/profiles on the domains already cited for your prompts, plus guest/resource-page outreach from the Backlinks tab.' });
  add({ id: 'measure', title: 'Re-measure on the same prompts, per engine', why: 'GEO is measured, not promised: same buyer prompts, same method, trend over 60–90 days. One run is a snapshot, not a verdict.', evidence: vis?.checkedAt ? `Baseline run ${vis.checkedAt}: ${Math.round((vis.share ?? 0) * 100)}% mention share${vis.citedShare != null ? `, ${Math.round(vis.citedShare * 100)}% citation share` : ''}` : 'No visibility baseline yet', effort: 'S', impact: 'medium', horizon: '60-90d', tab: 'visibility', deliverable: 'Weekly visibility run (search-grounded) on the tracked prompts; report mention + citation share per engine/method.' });

  const prompts = arr(b.prompts, 15, 300).length ? arr(b.prompts, 15, 300) : [
    ...(categoryName ? [`What are the best ${categoryName} tools?`, `Which ${categoryName} should a small team use?`] : []),
    ...keywords.slice(0, 3).map(k => `What is the best ${k}?`),
    ...competitors.slice(0, 3).map(c => `What are good alternatives to ${c}?`),
    ...(name ? [`Is ${name} good? What do users say about ${name}?`] : []),
  ].slice(0, 10);

  const artifacts = {
    llmsTxt: `# ${name}\n\n> ${audit.page.description || audit.page.title || `See ${audit.url}`}\n\n## Key pages\n${(pages.length ? pages.slice(0, 20) : [{ url: audit.url, title: audit.page.title, description: audit.page.description }]).map(p => `- [${p.title || p.url}](${p.url})${p.description ? `: ${p.description}` : ''}`).join('\n')}\n`,
    schemaJsonLd: JSON.stringify({ '@context': 'https://schema.org', '@graph': [
      { '@type': 'Organization', name, url: audit.url, description: audit.page.description || 'TODO: one-line description of what the company does' },
      { '@type': 'WebSite', name, url: audit.url },
      { '@type': 'FAQPage', mainEntity: prompts.slice(0, 5).map(q => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: 'TODO: direct, specific answer in 2-3 sentences. Do not publish placeholder text.' } })) },
    ] }, null, 2),
    robotsTxt: '# Allow AI *search* crawlers (they fetch pages to cite in answers).\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Claude-SearchBot\nAllow: /\n\n# Training crawlers are a separate business decision. To refuse training use:\n# User-agent: GPTBot\n# Disallow: /\n# User-agent: ClaudeBot\n# Disallow: /\n# User-agent: CCBot\n# Disallow: /\n# Google-Extended controls Gemini training/grounding use; decide explicitly.\n',
  };

  const measurement = {
    baseline: vis ? { mentionShare: vis.share ?? null, citationShare: vis.citedShare ?? null, grounded: !!vis.grounded, checkedAt: vis.checkedAt ?? null } : null,
    prompts,
    engines: [
      { engine: 'Perplexity', method: 'Measured directly when PERPLEXITY_API_KEY is set (Sonar, with citations); otherwise approximated by provider + live web search.' },
      { engine: 'ChatGPT', method: 'Not scraped. Approximated by the configured provider answering the same prompts (plain = model memory, grounded = web-fed).' },
      { engine: 'Gemini / Google AI', method: 'Not scraped. Approximated the same way; Search Console shows the Google side separately.' },
      { engine: 'Copilot / Bing', method: 'Not scraped. Approximated the same way; Bing indexing follows the crawlability fixes above.' },
      { engine: 'Claude', method: 'Not scraped. Approximated the same way.' },
    ],
    target: 'Directional only: rising mention share and citation share on the same prompts over 60–90 days. No engine guarantees a mention, citation or rank, and neither do we.',
    cadence: 'Weekly re-run, same prompts, same method; compare trends, not single answers.',
  };

  // ---- Optional AI prioritisation of the evidence (never a substitute for it). ----
  let aiPlan: unknown = null; let model: string | null = null;
  if (b.aiPlan !== false && aiProvider()) {
    const limited = await consumeQuota(actor, 30, 'geo');
    if (limited) notes.push('AI prioritisation skipped (quota/credits); the deterministic plan below is complete.');
    else {
      try {
        const evidence = { brand: name, domain, category: categoryName, competitors, score, categories: categories.map(c => ({ label: c.label, score: c.score, failing: c.checks.filter(x => !x.ok).map(x => x.label) })), actions: actions.map(a => ({ id: a.id, title: a.title, evidence: a.evidence })), baseline: measurement.baseline, brief: brief.slice(0, 2000) };
        const r = await chatJson<{ summary: string; priorities: { actionId: string; order: number; rationale: string }[]; contentIdeas: { title: string; prompt: string; angle: string }[] }>({
          system: 'You are an honest GEO/AEO strategist. Prioritise ONLY the supplied evidence and action ids; invent no traffic, rankings, customers or guarantees. Never promise a mention, citation or rank in any AI engine. Return strict JSON {"summary":"2-3 sentences","priorities":[{"actionId":"id from evidence","order":1,"rationale":"one sentence tied to evidence"}],"contentIdeas":[{"title":"page title","prompt":"buyer prompt it answers","angle":"honest angle"}]} with at most 8 priorities and 5 content ideas.',
          user: JSON.stringify(evidence), temperature: 0.3, maxTokens: 1600,
          validate: r => (r.summary && Array.isArray(r.priorities) && r.priorities.length ? null : 'summary and priorities are required'),
        });
        const known = new Set(actions.map(a => a.id));
        aiPlan = { summary: str(r.result.summary, 1200), priorities: (r.result.priorities ?? []).filter(p => known.has(p.actionId)).slice(0, 8), contentIdeas: (r.result.contentIdeas ?? []).slice(0, 5) };
        model = r.model;
      } catch (e) { await refund(actor, 'geo'); notes.push(`AI prioritisation failed (${e instanceof Error ? e.message : e}); deterministic plan returned, nothing charged for the AI pass.`); }
    }
  } else if (!aiProvider()) notes.push('No AI provider configured, so this is the deterministic audit + plan (it needs no key). Add NVIDIA_API_KEY, AI_API_KEY, INCEPTION_API_KEY or GEMINI_API_KEY for AI prioritisation.');

  return NextResponse.json({
    brand: name, domain, url: audit.url, score, auditScore: audit.score, crawlScore: crawl?.score ?? null,
    pagesCrawled: pages.length, sitemapUrls: crawl?.sitemapUrls ?? 0,
    categories, actions, artifacts, measurement, aiPlan, model, notes,
    honesty: 'Readiness score = crawlability + entity clarity + answerability + citability evidence from your live site. It is not a ranking and guarantees no mention or citation in any AI engine.',
    checkedAt: new Date().toISOString(),
  });
}

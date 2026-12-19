import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { aiProvider } from '@/lib/aiprovider';
import { chat, parseJson, AiError } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { googleAccess } from '@/lib/google';
import { gscState, readSearchConsole, GOOGLE_CONNECT_URL, performanceUrl, type GscState } from '@/lib/cmo/gsc';
import { briefPrompt, normalizeBrief, articleTarget, type SeoBrief } from '@/lib/cmo/seo';
export const runtime = 'nodejs';
export const maxDuration = 60;
/** Body: { domain?, site?, product?, category?, name?, brief?, language? }. Never answers with a 5xx for a missing connection. */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const domain = str(b?.domain ?? b?.url, 300);
  const product = str(b?.product ?? b?.name, 300);
  const category = str(b?.category, 200);
  const language = str(b?.language, 40) || 'English';
  const notes: string[] = [];

  // 1. Connection first: no work and no quota is spent when Google is not connected.
  let state: GscState;
  try { state = await gscState(domain); }
  catch (e) { state = { configured: true, connected: false, missing: [], domain, sites: [], site: null, googleError: e instanceof Error ? e.message : String(e), fix: 'Google could not be read. Reconnect Google in Integrations.' }; }
  if (!state.configured || !state.connected || !state.site) {
    return NextResponse.json({ connected: false, configured: state.configured, site: state.site, sites: state.sites.slice(0, 20), missing: state.missing, fix: state.fix, connectUrl: GOOGLE_CONNECT_URL });
  }
  const site = (() => { const explicit = str(b?.site, 300); return explicit && (!state.sites.length || state.sites.includes(explicit)) ? explicit : state.site; })();

  // 2. Real Search Console data, 28 days vs the 28 before.
  const limited = await consumeQuota(actor, 30, 'seo'); if (limited) return limited;
  let report;
  try {
    const token = await googleAccess();
    if (!token) { await refund(actor, 'seo'); return NextResponse.json({ connected: false, configured: true, site: null, sites: state.sites.slice(0, 20), fix: 'Google access was revoked or expired. Reconnect Google in Integrations.', connectUrl: GOOGLE_CONNECT_URL }); }
    report = await readSearchConsole(token, site);
  } catch (e) {
    await refund(actor, 'seo');
    return NextResponse.json({ connected: true, configured: true, site, error: e instanceof Error ? e.message : String(e), fix: 'Search Console could not be read. Reconnect Google in Integrations, then run the agent again.', connectUrl: GOOGLE_CONNECT_URL, findings: null, article: null });
  }

  // 3. One article brief written *from* the findings (skipped when there is nothing to write about yet).
  const target = articleTarget(report.findings);
  let article: SeoBrief | null = null; let model: string | null = null;
  if (!aiProvider()) notes.push('The AI provider is not configured, so the findings are real but no article brief was written. Add an AI key, then run the agent again.');
  else if (!target) { notes.push('Search Console has no query rows for this property in the last 28 days yet, so there is nothing to base an article brief on. Findings will appear as impressions accumulate.'); await refund(actor, 'seo'); }
  else {
    const p = briefPrompt({ product, category, domain: site, findings: report.findings, language });
    for (let attempt = 0; attempt < 2 && !article; attempt++) {
      try {
        const r = await chat({ json: true, temperature: 0.4, maxTokens: 1400, system: p.system, user: attempt ? `${p.user}\n\nYour previous answer was unusable. Return ONLY the JSON object with every required field filled.` : p.user });
        model = r.model;
        article = normalizeBrief(parseJson<unknown>(r.content));
        if (!article) notes.push('The provider returned an incomplete brief; retrying once.');
      } catch (e) {
        const msg = e instanceof AiError ? e.message : String(e);
        notes.push(`The article brief could not be written (${msg.slice(0, 160)}). The findings above are still real Search Console data.`);
        break;
      }
    }
    if (!article) { notes.push('Run the agent again to get the article brief; findings are saved.'); await refund(actor, 'seo'); }
  }

  return NextResponse.json({
    connected: true, configured: true, site, sites: state.sites.slice(0, 20),
    range: report.range, findings: report.findings, article, model,
    source: performanceUrl(site),
    ...(notes.length ? { notes } : {}),
  });
}

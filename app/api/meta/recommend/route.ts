import { aiProvider } from '@/lib/aiprovider';
import { NextResponse } from 'next/server';
import { consumeQuota } from '@/lib/auth';
import { readJson } from '@/lib/http';
import { chatChecked, parseJson } from '@/lib/ai';
import { INSIGHT_FIELDS, graph, isCtx, metaCtx, metaFail, normInsight, resultTypeFor, type Insight, type RawInsight } from '@/lib/meta';
export const runtime = 'nodejs'; export const maxDuration = 120;
type Rec = { title: string; why: string; action: string; impact: 'high' | 'medium' | 'low'; kind: 'creative' | 'audience' | 'budget' | 'delivery' | 'tracking' };
const IMPACTS = ['high', 'medium', 'low'] as const;
const KINDS = ['creative', 'audience', 'budget', 'delivery', 'tracking'] as const;

/**
 * Turn a Meta gate failure into a structured setup response the UI can render as steps instead of
 * a dead/raw-503 screen. HTTP status is preserved (the integration genuinely is not ready), but the
 * body explains exactly what is missing and what the user can do instead.
 */
function setupResponse(ctx: NextResponse) {
  return ctx.json().catch(() => ({})).then((d: { error?: string; setup?: string[] }) => {
    const error = d.error ?? 'Meta Ads is not ready for this workspace.';
    const missing = Array.isArray(d.setup) ? d.setup : [];
    let code = 'meta_not_ready';
    let steps: string[] = [];
    let alternative = { tab: 'budget', label: 'Use the Ad budget planner instead', why: 'The planner turns your own CPC/conversion assumptions into a channel plan with no Meta account needed.' };
    if (missing.some(k => k === 'META_APP_ID' || k === 'META_APP_SECRET' || k === 'SESSION_SECRET') || /is not configured/i.test(error)) {
      code = 'meta_app_not_configured';
      alternative = { tab: 'budget', label: 'Use the Ad budget planner instead', why: 'The planner works without any Meta app, key or ad account.' };
      steps = [
        'Create a Meta app at developers.facebook.com (type: Business) and add the Marketing API product.',
        `Set ${missing.length ? missing.join(', ') : 'META_APP_ID, META_APP_SECRET, SESSION_SECRET'} in the server environment (.env.local locally, Vercel project settings in production).`,
        'Add the OAuth redirect URI https://<your-domain>/api/meta/callback to the Meta app and restart the server.',
        'Open Integrations → Meta Ads, connect, then choose your ad account and Facebook Page.',
      ];
    } else if (/expired/i.test(error)) {
      code = 'meta_token_expired';
      steps = ['Open Integrations → Meta Ads.', 'Disconnect the expired connection, then reconnect with Facebook to get a fresh token.', 'Pick your ad account and Page again; the token is stored per workspace.'];
    } else if (/no ad account|pick an ad account/i.test(error)) {
      code = 'meta_ad_account_missing';
      steps = missing.includes('META_AD_ACCOUNT_ID') ? ['Set META_AD_ACCOUNT_ID (act_…) in the server environment and restart.', 'Or remove META_ADS_TOKEN and connect via OAuth so the account is saved per workspace.'] : ['Open Integrations → Meta Ads.', 'Pick the ad account (and Facebook Page) this workspace advertises with.', 'Come back to this tab and load the campaigns again.'];
    } else if (/token|connect/i.test(error)) {
      code = 'meta_not_connected';
      steps = ['Open Integrations → Meta Ads and connect with Facebook.', 'Approve ads_read, ads_management and business_management.', 'Pick your ad account and Page, then return to this tab.'];
    } else {
      steps = ['Check Integrations → Meta Ads for the current connection state.', 'Reconnect if the token expired or scopes were revoked at Meta.'];
    }
    return NextResponse.json({
      error, code, missing, setup: missing, steps, alternative, canRun: false,
      hint: 'Meta Ads is not set up for this workspace yet, so no campaign data can be read. Nothing is broken in this tab: the steps above fix it.',
    }, { status: ctx.status });
  });
}

/** Keep only well-formed AI recommendations; a malformed item must never crash the tab or lose the rule-based advice. */
function normaliseRecommendations(raw: unknown): Rec[] {
  if (!Array.isArray(raw)) return [];
  const out: Rec[] = [];
  for (const item of raw.slice(0, 5)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const title = typeof r.title === 'string' ? r.title.trim().slice(0, 140) : '';
    const why = typeof r.why === 'string' ? r.why.trim().slice(0, 800) : '';
    const action = typeof r.action === 'string' ? r.action.trim().slice(0, 400) : '';
    if (!title || !why || !action) continue;
    const impact = IMPACTS.includes(r.impact as Rec['impact']) ? r.impact as Rec['impact'] : 'medium';
    const kind = KINDS.includes(r.kind as Rec['kind']) ? r.kind as Rec['kind'] : 'delivery';
    out.push({ title, why, action, impact, kind });
  }
  return out;
}

/**
 * Optimisation advice grounded in the campaign's real insights. Deterministic rules first (always available, cite the
 * numbers), then the AI CMO rewrites/extends them when AI is configured. Advice only: nothing is changed at Meta.
 */
export async function POST(req: Request) {
  const ctx = await metaCtx(); if (!isCtx(ctx)) return setupResponse(ctx);
  const b = await readJson<{ campaignId?: string; targetCpa?: number; result?: string }>(req); const id = b?.campaignId ?? '';
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: 'Pass a numeric campaignId (the id returned by /api/meta/campaigns).', code: 'campaign_id_required', setup: [], steps: ['Load the campaigns list in this tab and pick one.'], canRun: false }, { status: 400 });
  }
  try {
    const t = ctx.conn.token; const rt = b?.result || await resultTypeFor(t, id);
    const [c, tot, ads] = await Promise.all([
      graph<{ name: string; effective_status: string; objective: string }>(t, id, { params: { fields: 'name,effective_status,objective' } }),
      graph<{ data: RawInsight[] }>(t, `${id}/insights`, { params: { fields: INSIGHT_FIELDS, date_preset: 'last_7d' } }),
      graph<{ data: RawInsight[] }>(t, `${id}/insights`, { params: { fields: `ad_id,ad_name,${INSIGHT_FIELDS}`, date_preset: 'last_7d', level: 'ad' } }),
    ]);
    const s: Insight | null = tot.data[0] ? normInsight(tot.data[0], rt) : null; const per = ads.data.map(a => normInsight(a, rt)); const cur = ctx.conn.currency ?? 'USD';
    const m = (x: number) => `${cur} ${x.toFixed(2)}`; const rules: Rec[] = [];
    if (!s || s.impressions === 0) rules.push({ title: c.effective_status === 'PAUSED' ? 'Campaign is paused' : 'No delivery yet', why: c.effective_status === 'PAUSED' ? 'It was created PAUSED and has not been launched.' : `Status is ${c.effective_status} with 0 impressions in 7 days.`, action: c.effective_status === 'PAUSED' ? 'Review targeting and creative, then Launch when ready.' : 'Check ad review status in Ads Manager and widen the audience if the estimate is under 100k.', impact: 'high', kind: 'delivery' });
    else {
      if (s.ctr < 0.8) rules.push({ title: 'Hook is not stopping the scroll', why: `CTR is ${s.ctr.toFixed(2)}% over ${s.impressions.toLocaleString()} impressions (Meta feed ads commonly land around 0.9–1.5%).`, action: 'Cut a new Ad Studio variant that opens on the pain point in the first 2 seconds, with captions burned in.', impact: 'high', kind: 'creative' });
      if (s.frequency > 3) rules.push({ title: 'Audience fatigue', why: `Frequency is ${s.frequency.toFixed(1)}: the same people see the ad 3+ times a week.`, action: 'Broaden interests or add a 1–3% lookalike, and rotate in a fresh creative.', impact: 'medium', kind: 'audience' });
      if (b?.targetCpa && s.cpa && s.cpa > b.targetCpa * 1.3) rules.push({ title: 'CPA above target', why: `CPA is ${m(s.cpa)} vs your target ${m(b.targetCpa)}.`, action: 'Shift budget to the best ad below, and switch optimisation to landing-page views if you optimise for clicks.', impact: 'high', kind: 'budget' });
      if (s.results === 0 && s.spend > 0) rules.push({ title: 'Spend without results', why: `${m(s.spend)} spent, 0 ${s.resultType.replace(/_/g, ' ')}s.`, action: 'Confirm the Meta Pixel / Conversions API fires on the landing page, then check the link works on mobile.', impact: 'high', kind: 'tracking' });
      const ranked = per.filter(a => a.impressions > 500).sort((x, y) => (x.cpa ?? 1e9) - (y.cpa ?? 1e9));
      if (ranked.length >= 2 && ranked[0].cpa && ranked.at(-1)!.cpa && ranked.at(-1)!.cpa! > ranked[0].cpa * 1.5) rules.push({ title: `Pause "${ranked.at(-1)!.adName}"`, why: `Its CPA (${m(ranked.at(-1)!.cpa!)}) is ${(ranked.at(-1)!.cpa! / ranked[0].cpa).toFixed(1)}× the best ad "${ranked[0].adName}" (${m(ranked[0].cpa)}).`, action: 'Pause the weakest ad so budget concentrates on the winner.', impact: 'medium', kind: 'creative' });
      if (!rules.length) rules.push({ title: 'Healthy: scale carefully', why: `CTR ${s.ctr.toFixed(2)}%, frequency ${s.frequency.toFixed(1)}${s.cpa ? `, CPA ${m(s.cpa)}` : ''}.`, action: 'Raise the daily budget by at most 20% every 3 days to avoid resetting learning.', impact: 'medium', kind: 'budget' });
    }
    let recs = rules; let source: 'rules' | 'ai' = 'rules'; let aiError: string | null = null;
    if (aiProvider() && s && s.impressions > 0) {
      const q = await consumeQuota(ctx.actor, 30, 'meta_recommend'); if (q) return q;
      try {
        const r = await chatChecked({ json: true, temperature: 0.3, maxTokens: 1200, system: 'You are the performance-marketing lead of Ikarvo\'s AI CMO optimising a Meta ad campaign. Use ONLY the numbers given; never invent metrics. Return strict JSON {"recommendations":[{"title":string,"why":string (cite the numbers),"action":string (one concrete step),"impact":"high"|"medium"|"low","kind":"creative"|"audience"|"budget"|"delivery"|"tracking"}]} with 3-5 items, highest impact first.',
          user: JSON.stringify({ campaign: c, currency: cur, last7d: s, ads: per, targetCpa: b?.targetCpa ?? null, ruleFindings: rules }) });
        const out = normaliseRecommendations(parseJson<{ recommendations?: unknown }>(r.content).recommendations);
        if (out.length) { recs = out; source = 'ai'; } else aiError = 'The AI reply did not contain usable recommendations.';
      } catch (e) { aiError = e instanceof Error ? e.message.slice(0, 200) : 'The AI advice step failed.'; /* keep rule-based findings */ }
    } else if (!aiProvider()) aiError = 'AI advice is not configured for this workspace, so these are rule-based findings from your Meta numbers (still accurate).';
    return NextResponse.json({
      source, campaign: c.name, summary: s, recommendations: recs,
      ...(source === 'rules' ? { degraded: true, note: aiError ?? 'Rule-based findings from your real Meta numbers.' } : {}),
    });
  } catch (e) { return metaFail(e); }
}

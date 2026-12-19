import { aiJsonRoute, NO_HYPE, briefText } from '@/lib/growth';
export const runtime = 'nodejs';
/** Reject a malformed narrative up-front so the Report tab never renders undefined arrays. */
const validate = (r: Record<string, unknown>) => {
  if (!r || typeof r !== 'object') return 'Return a JSON object.';
  if (typeof r.headline !== 'string' || !r.headline.trim()) return 'headline must be a non-empty string.';
  if (typeof r.summary !== 'string' || r.summary.trim().length < 20) return 'summary must be a paragraph of at least 20 characters.';
  if (!Array.isArray(r.wins) || !r.wins.length) return 'wins must be a non-empty array of strings.';
  if (!Array.isArray(r.concerns)) return 'concerns must be an array of strings (it can be empty).';
  if (!Array.isArray(r.nextActions) || !r.nextActions.length) return 'nextActions must be a non-empty array.';
  const bad = r.nextActions.find(a => !a || typeof a !== 'object' || typeof (a as Record<string, unknown>).action !== 'string' || !((a as Record<string, unknown>).action as string).trim() || typeof (a as Record<string, unknown>).why !== 'string' || typeof (a as Record<string, unknown>).channel !== 'string');
  if (bad) return 'Each nextAction needs string action, why and channel fields.';
  return null;
};
export const POST = aiJsonRoute(b => {
  // No numbers means nothing honest to summarise: one clear instruction beats a fabricated report.
  const data = b.data;
  if (!data || typeof data !== 'object' || !Object.keys(data as Record<string, unknown>).length) return 'There is nothing to report yet. Generate some posts, a crawl or a visibility run first, then write the summary.';
  return { maxTokens: 2000, validate,
  system: `You are a head of growth writing a weekly report for a founder. ${NO_HYPE} Only use numbers present in the data. If a data source is missing, say what to connect. Return strict JSON: {"headline":string,"summary":string,"wins":[string],"concerns":[string],"nextActions":[{"action":string,"why":string,"channel":string}]}`,
  user: `Data for the last 7-28 days (JSON):\n${JSON.stringify(data).slice(0, 14000)}\n\nBrief:\n${briefText(b.brief)}` } });

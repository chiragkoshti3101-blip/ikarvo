import { aiJsonRoute, NO_HYPE, briefText, normPlan, planRepairCalls, validatePlan, type Json } from '@/lib/growth';
import { str } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 120;

const SYSTEM = `You are a head of marketing writing the 30-day execution plan for a product that already has a strategy brief. ${NO_HYPE}
Ground every action in the product, positioning, keywords and channels you are given. No invented statistics or customers. Keep every string short.
Return strict JSON only:
{"plan":[{"week":1|2|3|4,"focus":string,"actions":[{"channel":string,"task":string,"effort":"S"|"M"|"L"}]}]}
Requirements: exactly weeks 1-4; 3-5 concrete actions per week (12-20 total); every action names a real channel (SEO, Blog, LinkedIn, X, Reddit, Email, Landing page, Communities, PR, Video) and one specific task with a verb and a subject; effort is S, M or L; week 1 should ship something visible on the site, later weeks build on it.`;

/** Regenerate ONLY the 30-day plan (keeps the rest of the brief), used by "Regenerate plan" in the Strategy tab and the CMO chat. */
export const POST = aiJsonRoute(b => {
  const url = str(b.url, 300), title = str(b.title, 200), description = str(b.description, 300), notes = str(b.notes, 2000);
  const brief = briefText(b.brief), page = str(b.pageText, 6000);
  if (!brief && page.length < 80 && notes.length < 40) return 'Write the strategy brief first, or run the site audit.';
  const ctx = `URL: ${url}\nTitle: ${title}\nMeta description: ${description}\nOwner notes: ${notes || '(none)'}\n\nEXISTING STRATEGY BRIEF:\n${brief || '(not written yet)'}\n\nPAGE TEXT (excerpt):\n${page}`;
  return { maxTokens: 2600, system: SYSTEM, user: ctx, normalize: normPlan, validate: validatePlan, repair: (r: Json) => planRepairCalls(r, ctx), rounds: 3 };
});

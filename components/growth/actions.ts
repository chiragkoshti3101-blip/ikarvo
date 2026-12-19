import type { Handoff } from '../ws';
import { api, ApiError } from '@/lib/client/api';
import { briefFor, type Brand, type PlanWeek } from './useBrand';

type Issue = { severity?: string; message: string };
/** Build Studio brief that rebuilds a page with its audit issues fixed. */
export function fixPagePrompt(o: { url: string; title?: string; description?: string; h1?: string[]; text?: string; issues: Issue[]; brief?: string }) {
  return [`Rebuild the page ${o.url} as a fast, accessible, single-file page with these problems fixed:`, ...o.issues.map(i => `- ${i.severity ? `[${i.severity}] ` : ''}${i.message}`),
    '', 'Keep the meaning of the current page:', o.title && `Current title: ${o.title}`, o.description && `Current description: ${o.description}`, o.h1?.length && `Current H1: ${o.h1.join(' / ')}`, o.text && `Current copy (excerpt): ${o.text.slice(0, 1200)}`,
    o.brief && `\nBrand brief:\n${o.brief.slice(0, 1200)}`,
    '', 'Requirements: one H1, title under 60 characters, meta description 120-160 characters, canonical link, Open Graph tags with og:image, Organization + WebPage JSON-LD, alt text on every image, a clear primary call to action.'].filter(Boolean).join('\n');
}

type Snap = { domain: string; home: { title?: string; desc?: string; heads?: string[]; prices?: string[]; ctas?: string[] }; pricing: { prices?: string[]; status: number } };
/** Landing page that positions against one competitor, using what their site actually says. */
export function beatPrompt(s: Snap, brief: string) {
  return [`A landing page that wins buyers comparing us with ${s.domain}.`, '', `What ${s.domain} says today (from a live snapshot):`, `- Title: ${s.home.title ?? ''}`, `- Pitch: ${s.home.desc ?? ''}`,
    `- Headings: ${(s.home.heads ?? []).slice(0, 8).join(' | ')}`, `- Prices seen: ${[...(s.pricing.prices ?? []), ...(s.home.prices ?? [])].slice(0, 8).join(', ') || 'none published'}`, `- Their CTAs: ${(s.home.ctas ?? []).join(', ')}`,
    '', brief ? `Our product:\n${brief.slice(0, 1500)}` : 'Our product: (describe it here)',
    '', 'Structure: a headline that names the gap they leave open, a "why teams switch" section, an honest comparison table (mark any claim about them we have not verified as "check"), pricing clarity, migration steps, FAQ, sign-up form. No made-up testimonials or stats.'].join('\n');
}

/** Where a plan / report task should take the user. */
export function routeTask(channel: string, task: string, from: string): Handoff {
  const c = `${channel} ${task}`.toLowerCase();
  if (/email|newsletter|lifecycle|drip|sequence/.test(c)) return { kind: 'tab', tab: 'email', from };
  if (/analytics|report|measure|search console|ga4|tracking/.test(c)) return { kind: 'tab', tab: 'report', from };
  if (/seo|site|technical|schema|crawl|index|sitemap|page speed/.test(c)) return { kind: 'tab', tab: 'crawl', from };
  if (/blog|article|content|guest post|guide|search|keyword/.test(c)) return { kind: 'article', topic: task.slice(0, 200), from };
  if (/video|youtube|tiktok|reels|ugc|creator script|shorts/.test(c)) return { kind: 'tab', tab: 'ugc', from };
  if (/ad|paid|meta|google ads|creative|campaign/.test(c)) return { kind: 'ad', angle: task.slice(0, 300), from };
  if (/landing|product page|build|page|conversion|website/.test(c)) return { kind: 'build', prompt: task, from };
  if (/reddit|community|forum|hacker news|hn|show hn/.test(c)) return { kind: 'tab', tab: /hacker news|hn/.test(c) ? 'hn' : 'community', from };
  if (/outreach|influencer|partner|collab/.test(c)) return { kind: 'tab', tab: 'influencers', from };
  if (/backlink|pr|directory|link/.test(c)) return { kind: 'tab', tab: 'backlinks', from };
  if (/launch|product hunt/.test(c)) return { kind: 'tab', tab: 'launch', from };
  return { kind: 'post', text: task, channel: /linkedin/.test(c) ? 'LinkedIn' : /thread/.test(c) ? 'Threads' : 'X', from };
}

/* ---------------- 30-day plan helpers (shared by Strategy, CMO home and chat) ---------------- */
export const taskKey = (week: number, i: number) => `${week}-${i}`;
export const planTotal = (plan: PlanWeek[]) => plan.reduce((n, w) => n + (w.actions?.length ?? 0), 0);
export function planDone(plan: PlanWeek[], done: string[]) {
  let n = 0; for (const w of plan) (w.actions ?? []).forEach((_, i) => { if (done.includes(taskKey(w.week, i))) n++; }); return n;
}
export function weekProgress(plan: PlanWeek[], done: string[]) {
  return plan.map(w => ({ week: w.week, focus: w.focus, total: w.actions?.length ?? 0, done: (w.actions ?? []).filter((_, i) => done.includes(taskKey(w.week, i))).length }));
}
/** The week the user is on: the first week that still has an open task (never assumes plan[0] exists). */
export function currentWeek(plan: PlanWeek[], done: string[]): PlanWeek | null {
  const sorted = [...plan].sort((a, b) => a.week - b.week);
  return sorted.find(w => (w.actions ?? []).some((_, i) => !done.includes(taskKey(w.week, i)))) ?? sorted[sorted.length - 1] ?? null;
}
export function planProblems(plan: PlanWeek[]): string[] {
  const present = plan.map(w => w.week); const out: string[] = [];
  const missing = [1, 2, 3, 4].filter(n => !present.includes(n));
  if (missing.length) out.push(`week${missing.length > 1 ? 's' : ''} ${missing.join(', ')} missing`);
  const thin = plan.filter(w => (w.actions?.length ?? 0) < 3).map(w => w.week);
  if (thin.length) out.push(`week${thin.length > 1 ? 's' : ''} ${thin.join(', ')} has fewer than 3 actions`);
  const total = planTotal(plan); if (total && (total < 12 || total > 20)) out.push(`${total} tasks (target 12-20)`);
  return out;
}

/** Regenerate only the 30-day plan from the saved brief (one small AI call, same logic the API uses). */
export async function createPlan(brand: Brand, notes?: string): Promise<PlanWeek[]> {
  const r = await api<{ result: { plan?: PlanWeek[] } }>('/api/growth/brief/plan', {
    url: brand.url, title: brand.audit?.page.title, description: brand.audit?.page.description, pageText: brand.audit?.page.text,
    notes: notes ?? brand.notes, brief: briefFor(brand),
  });
  const plan = Array.isArray(r.result?.plan) ? r.result.plan.filter(w => w && Array.isArray(w.actions) && w.actions.length) : [];
  if (!plan.length) throw new ApiError('The AI returned an empty plan. Please try again.');
  return plan;
}

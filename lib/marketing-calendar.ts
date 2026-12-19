/**
 * Pure helpers shared by the Marketing UI: turn a generated plan (dayOffset + HH:MM) into scheduled
 * timestamps, and decide whether a saved campaign/listing is complete enough to render. No imports, so
 * the behaviour the UI depends on can be unit-tested without a browser.
 */

export type PlannedPost = { channel: string; dayOffset: number; time: string; text: string; hashtags: string[] };
export type ScheduledPost = { channel: string; when: string; at: string; text: string; hashtags: string[] };

const pad = (n: number): string => String(n).padStart(2, '0');

/** `datetime-local` value in the viewer's local timezone. */
export const localInput = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * Map generated posts onto real times: day 0 starts tomorrow (not today at midnight), using the returned
 * `dayOffset` spread and each post's `time`. Sorted by day so the timeline/`.ics` show the whole window.
 */
export function schedulePlannedPosts(planned: PlannedPost[], base = new Date()): ScheduledPost[] {
  const start = new Date(base); start.setHours(0, 0, 0, 0);
  return planned.map(p => {
    const d = new Date(start);
    const offset = Math.min(60, Math.max(0, Math.trunc(Number(p.dayOffset) || 0)));
    d.setDate(d.getDate() + 1 + offset);
    const m = /^(\d{1,2}):(\d{2})$/.exec(p.time || '');
    const hh = m ? Math.min(23, Number(m[1])) : 10;
    const mm = m ? Math.min(59, Number(m[2])) : 0;
    d.setHours(hh, mm, 0, 0);
    return { channel: p.channel, when: localInput(d), at: d.toISOString(), text: p.text, hashtags: p.hashtags ?? [] };
  }).sort((a, b) => a.at.localeCompare(b.at));
}

type AnyRec = Record<string, unknown>;
const rec = (v: unknown): AnyRec => (v && typeof v === 'object' && !Array.isArray(v) ? v as AnyRec : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A campaign is renderable when the copy QA expects is present (positioning is shown too, but not required). */
export function campaignRenderable(v: unknown): boolean {
  const c = rec(v);
  return typeof c.headline === 'string' && c.headline.length > 0 && arr(c.angles).length > 0 && arr(c.emails).length > 0 && arr(c.adCopy).length > 0;
}

/** A listing is renderable when name/tagline/features/faq exist — the parts the panel renders. */
export function listingRenderable(v: unknown): boolean {
  const l = rec(v);
  return typeof l.name === 'string' && l.name.length > 0 && typeof l.tagline === 'string' && l.tagline.length > 0 && arr(l.features).length > 0 && arr(l.faq).length > 0;
}

/** Pick the newest saved doc by `updated_at`, so a reload rehydrates the last generated result. */
export function newestByUpdatedAt<T extends { updated_at?: string }>(list: T[]): T | undefined {
  return [...list].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))[0];
}

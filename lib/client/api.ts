export class ApiError extends Error { constructor(message: string, public setup?: string[], public status = 0) { super(message); } }

export async function api<T>(url: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, { ...(body === undefined ? { cache: 'no-store' as const } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(180_000) });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new ApiError('That took too long and timed out. Check your connection and try again — nothing was charged for a failed action.', undefined, 408);
    throw new ApiError('Network error — you appear to be offline or the server is unreachable. Try again in a moment.', undefined, 0);
  }
  const d = await r.json().catch(() => ({}));
  if (body !== undefined && typeof window !== 'undefined') window.dispatchEvent(new Event('ikarvo:credits'));
  if (!r.ok) throw new ApiError(d.error || (r.status === 429 ? 'Too many requests — wait a minute and try again.' : r.status >= 500 ? 'Server error. Try again; if it keeps happening, contact support.' : `Request failed (${r.status}).`), d.setup, r.status);
  return d as T;
}

export type Feature = { ok: boolean; label: string; missing: string[]; note?: string };
export type Status = { preview: boolean; supabase: Feature; ai: Feature; github: Feature; vercel: Feature; stripe: Feature; media: Feature; sessions: Feature; x: Feature; linkedin: Feature; wordpress: Feature; reddit: Feature; google: Feature; search: Feature; youtube: Feature; xsearch: Feature; grounded: Feature; scheduler: Feature };

export function download(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type })); const a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const uid = () => crypto.randomUUID();
export const fmtDate = (s: string) => new Date(s).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

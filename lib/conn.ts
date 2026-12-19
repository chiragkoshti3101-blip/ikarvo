import 'server-only';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { isPreviewMode } from '@/lib/env';

/**
 * Per-user OAuth token store. The sealed (AES-256-GCM) token lives in the user's own
 * `settings` row (RLS: owner only) so it follows them across browsers and devices,
 * with the httpOnly cookie kept as a fast local cache.
 *
 * `settings` is used instead of a dedicated `user_connections` table because that
 * migration was never applied to the live project; `settings` already exists and is
 * owner-scoped by RLS, which is all a per-user sealed token needs.
 */
const PROVIDER: Record<string, 'github' | 'vercel' | 'google'> = { kx_gh: 'github', kx_vc: 'vercel', kx_gg: 'google' };
const title = (p: string) => `conn:${p}`;

async function db() {
  if (isPreviewMode()) return null;
  try { const sb = await createClient(); const { data: { user } } = await sb.auth.getUser(); return user ? { sb, uid: user.id } : null; } catch { return null; }
}

/** Sealed value for this user: cookie first, then their database row. */
export async function connValue(cookie: string): Promise<string | undefined> {
  const c = (await cookies()).get(cookie)?.value; if (c) return c;
  const p = PROVIDER[cookie]; const d = p && await db(); if (!d) return undefined;
  const { data } = await d.sb.from('settings').select('data').eq('title', title(p)).maybeSingle();
  return (data as { data?: { sealed?: string } } | null)?.data?.sealed ?? undefined;
}

export async function saveConn(cookie: string, sealed: string, label?: string) {
  const p = PROVIDER[cookie]; const d = p && await db(); if (!d) return;
  try {
    const { data: existing } = await d.sb.from('settings').select('id').eq('title', title(p)).limit(1);
    const id = (existing as { id: string }[] | null)?.[0]?.id;
    if (id) await d.sb.from('settings').update({ data: { sealed, label: label ?? null }, updated_at: new Date().toISOString() }).eq('id', id);
    else await d.sb.from('settings').insert({ user_id: d.uid, title: title(p), data: { sealed, label: label ?? null } });
  } catch { /* the cookie still carries the connection for this browser */ }
}

export async function dropConn(cookie: string) {
  try { (await cookies()).delete(cookie); } catch { /* read-only context */ }
  const p = PROVIDER[cookie]; const d = p && await db(); if (!d) return;
  try { await d.sb.from('settings').delete().eq('title', title(p)); } catch { /* ignore */ }
}

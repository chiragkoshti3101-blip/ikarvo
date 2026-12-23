import 'server-only';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { isPreviewMode } from '@/lib/env';

/**
 * Per-user OAuth token store (GitHub, Vercel, Google). The sealed (AES-256-GCM) token
 * lives in `user_connections`, a table with owner-only RLS tied to auth.uid(), so it
 * follows the user across browsers and devices. The httpOnly cookie is a fast local
 * cache. Rows written by older builds (`settings`, title `conn:<provider>`) are still
 * read as a fallback so existing connections keep working until the new migration is
 * applied. Adding a provider is one entry in PROVIDER plus the migration check list.
 */
const PROVIDER: Record<string, 'github' | 'vercel' | 'google'> = { kx_gh: 'github', kx_vc: 'vercel', kx_gg: 'google' };
const title = (p: string) => `conn:${p}`;

async function db() {
  if (isPreviewMode()) return null;
  try { const sb = await createClient(); const { data: { user } } = await sb.auth.getUser(); return user ? { sb, uid: user.id } : null; } catch { return null; }
}

/** Sealed value for this user: cookie first, then `user_connections`, then the legacy `settings` row. */
export async function connValue(cookie: string): Promise<string | undefined> {
  const c = (await cookies()).get(cookie)?.value; if (c) return c;
  const p = PROVIDER[cookie]; const d = p && await db(); if (!p || !d) return undefined;
  try {
    const { data, error } = await d.sb.from('user_connections').select('sealed').eq('user_id', d.uid).eq('provider', p).maybeSingle();
    if (!error && data?.sealed) return data.sealed as string;
  } catch { /* table missing until the migration is applied: use the legacy row */ }
  const { data } = await d.sb.from('settings').select('data').eq('title', title(p)).maybeSingle();
  return (data as { data?: { sealed?: string } } | null)?.data?.sealed ?? undefined;
}

export async function saveConn(cookie: string, sealed: string, label?: string) {
  const p = PROVIDER[cookie]; const d = p && await db(); if (!p || !d) return;
  try {
    const { error } = await d.sb.from('user_connections').upsert(
      { user_id: d.uid, provider: p, sealed, account_label: label ?? null, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,provider' },
    );
    if (!error) {
      // Drop any legacy copy so the old and new stores cannot disagree.
      await d.sb.from('settings').delete().eq('title', title(p));
      return;
    }
  } catch { /* fall back to the legacy row */ }
  try {
    const { data: existing } = await d.sb.from('settings').select('id').eq('title', title(p)).limit(1);
    const id = (existing as { id: string }[] | null)?.[0]?.id;
    if (id) await d.sb.from('settings').update({ data: { sealed, label: label ?? null }, updated_at: new Date().toISOString() }).eq('id', id);
    else await d.sb.from('settings').insert({ user_id: d.uid, title: title(p), data: { sealed, label: label ?? null } });
  } catch { /* the cookie still carries the connection for this browser */ }
}

export async function dropConn(cookie: string) {
  try { (await cookies()).delete(cookie); } catch { /* read-only context */ }
  const p = PROVIDER[cookie]; const d = p && await db(); if (!p || !d) return;
  try { await d.sb.from('user_connections').delete().eq('user_id', d.uid).eq('provider', p); } catch { /* ignore */ }
  try { await d.sb.from('settings').delete().eq('title', title(p)); } catch { /* ignore */ }
}

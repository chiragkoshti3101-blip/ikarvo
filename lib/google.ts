import { connValue, dropConn } from '@/lib/conn';
import 'server-only';
import { appCred } from '@/lib/appcreds';
import { unseal } from '@/lib/seal';
export const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/webmasters.readonly', 'https://www.googleapis.com/auth/analytics.readonly'];
export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
export const googleKeys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'];
/** Exchanges the sealed refresh token for a short-lived access token. */
export async function googleAccess(): Promise<string | null> {
  const s = unseal<{ refresh: string }>(await connValue('kx_gg')); if (!s?.refresh) return null;
  const [client_id, client_secret] = await Promise.all([appCred('GOOGLE_CLIENT_ID'), appCred('GOOGLE_CLIENT_SECRET')]);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: client_id ?? '', client_secret: client_secret ?? '', refresh_token: s.refresh, grant_type: 'refresh_token' }) });
  const d = await r.json().catch(() => ({}));
  // invalid_grant = the user revoked access or the refresh token expired (7 days for apps in "Testing"). Treat as disconnected.
  if (d.error === 'invalid_grant') { await dropConn('kx_gg'); return null; }
  if (!r.ok) throw new Error(`Google token refresh failed: ${d.error_description ?? d.error ?? r.status}`);
  return d.access_token ?? null;
}
/** Scopes the user granted at connect time (stored alongside the refresh token). */
export async function googleScopes(): Promise<string[]> {
  const s = unseal<{ scope?: string }>(await connValue('kx_gg')); return (s?.scope ?? GOOGLE_SCOPES.join(' ')).split(' ');
}

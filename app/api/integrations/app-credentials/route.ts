import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { readJson } from '@/lib/http';
import { APP_PROVIDERS, appCredsState, clearAppProvider, saveAppProvider, type AppProvider } from '@/lib/appcreds';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Owner-level OAuth app credentials, editable from the Integrations page with no redeploy.
 *
 * GET    → configured flags, exact missing variable names and the redirect URI to paste
 *          into the provider console. Never a stored value (even a client id is omitted).
 * POST   → { provider, clientId, clientSecret, slug? } sealed into `settings`. Owner only.
 * DELETE → { provider } (or ?provider=) removes the stored values; env takes over again.
 */

const badProvider = (p: string) => !APP_PROVIDERS.includes(p as AppProvider);

export async function GET(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  return NextResponse.json(await appCredsState(actor, new URL(req.url).origin));
}

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req) as Record<string, unknown>;
  const provider = typeof b?.provider === 'string' ? b.provider.trim() : '';
  if (badProvider(provider)) return NextResponse.json({ ok: false, error: `Unknown provider. Pass one of ${APP_PROVIDERS.join(', ')}.` }, { status: 400 });
  const r = await saveAppProvider(actor, provider as AppProvider, b, new URL(req.url).origin);
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error, setup: r.setup }, { status: r.status });
  return NextResponse.json({ ok: true, provider, redirectUri: r.redirectUri, state: await appCredsState(actor, new URL(req.url).origin) });
}

export async function DELETE(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req) as Record<string, unknown> | null;
  const provider = (new URL(req.url).searchParams.get('provider') ?? (typeof b?.provider === 'string' ? b.provider : '')).trim();
  if (badProvider(provider)) return NextResponse.json({ ok: false, error: `Unknown provider. Pass one of ${APP_PROVIDERS.join(', ')}.` }, { status: 400 });
  const r = await clearAppProvider(actor, provider as AppProvider, new URL(req.url).origin);
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error, setup: r.setup }, { status: r.status });
  return NextResponse.json({ ok: true, provider, state: await appCredsState(actor, new URL(req.url).origin) });
}

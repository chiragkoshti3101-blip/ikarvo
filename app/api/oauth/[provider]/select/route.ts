import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { fail, readJson, str } from '@/lib/http';
import { selectMetaPage } from '@/lib/oauth';
export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';

/** POST /api/oauth/meta-social/select { pageId } — choose which granted Page (and its linked IG) publishing uses. */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (provider !== 'meta-social') return fail(404, 'Page selection only applies to meta-social.');
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const pageId = str((await readJson(req))?.pageId, 64);
  if (!pageId) return fail(400, 'pageId is required.');
  if (!(await selectMetaPage(actor, pageId))) return fail(400, 'That Page is not in your granted Pages. Reconnect Facebook Page + Instagram first.');
  return NextResponse.json({ ok: true, pageId });
}

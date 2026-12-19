import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { AiError } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { aiProvider } from '@/lib/aiprovider';
import { briefText } from '@/lib/growth';
import { fail, readJson, str } from '@/lib/http';
import { discoverCompetitors, serverDeps } from '@/lib/competitors';
export const runtime = 'nodejs';
export const maxDuration = 60;
/**
 * Auto-find competitors. Candidates come from niche-targeted live search, are resolved to real company domains and
 * verified by fetching their homepage. A second model pass scores category/product fit, so "verified" means "domain
 * exists AND the ranker confirmed it competes directly". If fewer than 2 relevant candidates survive we return
 * verified:false with an honest note (never green badges over wrong-category sites); if nothing verifies at all,
 * model-only names are returned unverified.
 */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req);
  const name = str(b?.name, 100), category = str(b?.category, 100);
  const domain = str(b?.domain, 200).replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  if (!name) return fail(400, 'Need the product name (write the strategy brief first).');
  if (!aiProvider()) return fail(503, 'Finding competitors needs an AI provider.', ['AI_API_KEY or INCEPTION_API_KEY']);
  const limited = await consumeQuota(actor, 30, 'competitors'); if (limited) return limited;
  try {
    const result = await discoverCompetitors({ name, category, domain, brief: briefText(b?.brief) }, await serverDeps());
    if (!result.competitors.length) {
      // Nothing to show, so the request is free. Real domains existed but none were relevant -> honest 200 + note.
      await refund(actor, 'competitors');
      if (!result.candidates) return fail(422, 'No verifiable competitors found. Search returned only directories or articles — try a more specific category, or add a competitor manually.');
      return NextResponse.json(result);
    }
    if (!result.modelUsed) await refund(actor, 'competitors');
    return NextResponse.json(result);
  } catch (e) {
    await refund(actor, 'competitors');
    const err = e instanceof AiError ? e : new AiError(e instanceof Error ? e.message : String(e));
    return fail(err.status, err.message);
  }
}

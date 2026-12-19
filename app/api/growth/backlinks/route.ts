import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { fail, readJson, str } from '@/lib/http';
import { webSearch } from '@/lib/search';
import { pickSites, planOpportunities, plainQueries, type QueryResult } from './plan';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Finds link opportunities from plain search footprints, then classifies them rule-based.
 * Never fails the tab on an upstream search error: it degrades to a labelled, non-AI plan so the
 * user still gets actionable opportunities with a clear reason (no 502 on a Serper free-plan 400).
 */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req);
  const topic = str(b?.topic, 120);
  if (topic.length < 3) return fail(400, 'Enter your topic or category.');
  const own = str(b?.domain, 200).replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').toLowerCase();
  const competitors = (Array.isArray(b?.competitors) ? b.competitors : []).map((c: unknown) => str(c, 60)).filter(Boolean).slice(0, 3);

  const plays = plainQueries(topic, competitors);
  const results: QueryResult[] = []; const failures: string[] = [];
  for (const { query, play } of plays) {
    try { results.push({ query, play, hits: await webSearch(query, 8) }); } catch (e) { failures.push(e instanceof Error ? e.message : String(e)); }
  }
  const out = pickSites(results, own);

  // Real search worked (at least partly): keep it, but say when coverage was reduced.
  if (out.length) {
    const partial = failures.length
      ? `${failures.length} of ${plays.length} searches were rejected by the search provider, so this list may be thinner than usual (${failures[0].slice(0, 180)}).`
      : undefined;
    return NextResponse.json({ opportunities: out.slice(0, 60), source: 'search', verified: true, searched: plays.length, reason: partial });
  }

  // Search failed or found nothing: degrade to the model-free plan instead of a 502.
  const reason = failures.length
    ? `Live search is unavailable right now (${failures[0].slice(0, 200)}). These are planned opportunities, not verified sites: each is a concrete next move you can run yourself.`
    : 'Live search returned no sites for this topic. These are planned opportunities, not verified sites: each is a concrete next move you can run yourself.';
  return NextResponse.json({
    opportunities: planOpportunities(topic, competitors),
    source: 'plan', verified: false, planned: true, searched: plays.length, reason,
  });
}

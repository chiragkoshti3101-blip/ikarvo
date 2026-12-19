import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { envValue } from '@/lib/env';
import { safeFetch } from '@/lib/site';
import { readJson } from '@/lib/http';
import {
  cacheState, NO_SCORES, scorePage, sourceLabel, type CacheEntry, type Diagnostics, type Scores, type Strategy,
} from './estimate';
import { checkPageUrl } from './url';

export const runtime = 'nodejs';
export const maxDuration = 90;

type Source = 'pagespeed' | 'cache' | 'estimate' | 'degraded';
type Payload = {
  url: string;
  strategy: Strategy;
  scores: Scores;
  at: string;
  /** True when the scores are a local estimate rather than a real Lighthouse run. */
  estimated: boolean;
  source: Source;
  sourceLabel: string;
  /** Why a real run was not used. Shown verbatim by the UI. */
  reason?: string;
  cached?: boolean;
  stale?: boolean;
  diagnostics?: Diagnostics;
  findings?: string[];
};

/**
 * Last scores per (url, strategy). Module-level so it survives between requests in the same
 * server instance: a real PageSpeed result is reused for 6 h, which is also how we ride out
 * Google's shared-quota 429s without showing the tab a 503.
 */
const CACHE = new Map<string, CacheEntry & { diagnostics?: Diagnostics; findings?: string[] }>();
const GOOGLE_TIMEOUT_MS = 40_000;
const IMAGE_HEAD_LIMIT = 5;
const IMAGE_HEAD_TIMEOUT_MS = 2_500;

const isScores = (s: Partial<Scores> | null | undefined): s is Scores =>
  !!s && ['performance', 'accessibility', 'bestPractices', 'seo'].some(k => typeof (s as Record<string, unknown>)[k] === 'number');

function realPayload(url: string, strategy: Strategy, scores: Scores, at: string, extra: Partial<Payload> = {}): Payload {
  const source = extra.source ?? 'pagespeed';
  return { url, strategy, scores, at, estimated: false, source, sourceLabel: sourceLabel(source), ...extra };
}

/** Ask Google PageSpeed Insights. Never throws: returns the reason it could not be used. */
async function runPagespeed(u: URL, strategy: Strategy): Promise<{ scores: Scores | null; reason: string }> {
  const q = new URLSearchParams({ url: u.toString(), strategy });
  ['performance', 'accessibility', 'best-practices', 'seo'].forEach(c => q.append('category', c));
  if (envValue('PAGESPEED_API_KEY')) q.set('key', envValue('PAGESPEED_API_KEY'));
  let res: Response;
  try {
    res = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS), cache: 'no-store' });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { scores: null, reason: /timeout|abort/i.test(msg) ? 'PageSpeed took too long to answer (timed out after 40 seconds).' : `PageSpeed could not be reached (${msg.slice(0, 120)}).` };
  }
  const d = await res.json().catch(() => null) as { error?: { message?: string }; lighthouseResult?: { categories?: Record<string, { score?: number }> } } | null;
  if (!res.ok) {
    const detail = d?.error?.message ? `: ${String(d.error.message).slice(0, 180)}` : '';
    if (res.status === 429 || /quota/i.test(d?.error?.message ?? '')) return { scores: null, reason: `Google's shared PageSpeed quota is exhausted right now (HTTP 429)${detail}` };
    return { scores: null, reason: `PageSpeed returned HTTP ${res.status}${detail}` };
  }
  const cats = d?.lighthouseResult?.categories;
  if (!cats) return { scores: null, reason: 'PageSpeed returned an incomplete report (no Lighthouse categories).' };
  const s = (k: string) => cats[k]?.score == null ? null : Math.round(cats[k]!.score! * 100);
  const scores: Scores = { performance: s('performance'), accessibility: s('accessibility'), bestPractices: s('best-practices'), seo: s('seo') };
  if (!isScores(scores)) return { scores: null, reason: 'PageSpeed returned an incomplete report (missing scores).' };
  return { scores, reason: '' };
}

/**
 * Best-effort image weight. Only same-origin images from the already-fetched page are HEADed,
 * with manual redirects, so this cannot be used to probe internal addresses. Any failure simply
 * means those images fall back to the per-image assumption inside scorePage().
 */
async function measureImages(html: string, base: URL): Promise<{ bytes: number; measured: number }> {
  const srcs = [...html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)]
    .map(m => { try { return new URL(m[1], base); } catch { return null; } })
    .filter((x): x is URL => !!x && x.protocol === 'https:' && x.hostname === base.hostname)
    .slice(0, IMAGE_HEAD_LIMIT);
  let bytes = 0; let measured = 0;
  await Promise.all(srcs.map(async img => {
    try {
      const r = await fetch(img.toString(), { method: 'HEAD', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(IMAGE_HEAD_TIMEOUT_MS) });
      if (!r.ok) return;
      const len = Number(r.headers.get('content-length'));
      if (Number.isFinite(len) && len > 0) { bytes += len; measured += 1; }
    } catch { /* unmeasured image: estimateImageBytes handles it */ }
  }));
  return { bytes, measured };
}

/** Fetch the page ourselves and derive an estimate. Throws only if the page itself is unreachable. */
async function localEstimate(u: URL, strategy: Strategy) {
  const t0 = Date.now();
  const { res, url, ms } = await safeFetch(u, 15_000);
  const html = (await res.text()).slice(0, 2_000_000);
  const ttfb = ms || Math.max(1, Date.now() - t0);
  const img = res.ok ? await measureImages(html, url) : { bytes: 0, measured: 0 };
  const reported = Number(res.headers.get('content-length'));
  return scorePage({
    html, ttfbMs: ttfb, status: res.status, strategy,
    imageBytesMeasured: img.bytes, imagesMeasured: img.measured,
    htmlBytesReported: Number.isFinite(reported) && reported > 0 ? reported : null,
    secure: url.protocol === 'https:',
  });
}

function respond(p: Payload) {
  return NextResponse.json(p, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Lighthouse scores via Google PageSpeed Insights (works without a key at low volume;
 * PAGESPEED_API_KEY raises limits). Never fails the tab on Google's shared quota: it falls back
 * to the last real result, then to a clearly labelled local estimate computed from the HTML.
 */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req);
  const check = checkPageUrl(b?.url);
  if (!check.ok) return NextResponse.json({ error: check.error, code: check.code, field: check.field }, { status: 400 });
  const u = check.url;
  const strategy: Strategy = b?.strategy === 'desktop' ? 'desktop' : 'mobile';
  const cacheKey = `${u.toString()}|${strategy}`;
  const entry = CACHE.get(cacheKey);
  const state = cacheState(entry);

  // A fresh real run (or a recent estimate) is served straight from memory.
  if (entry && state === 'fresh-real') {
    return respond(realPayload(u.toString(), strategy, entry.scores, new Date(entry.at).toISOString(), { source: 'cache', cached: true }));
  }
  if (entry && state === 'fresh-estimate') {
    return respond({
      url: u.toString(), strategy, scores: entry.scores, at: new Date(entry.at).toISOString(),
      estimated: true, source: 'estimate', sourceLabel: sourceLabel('estimate'), cached: true,
      reason: 'Reusing the estimate computed a few minutes ago while Google\'s PageSpeed quota is unavailable.',
      diagnostics: entry.diagnostics, findings: entry.findings,
    });
  }

  const google = await runPagespeed(u, strategy);
  const now = Date.now();
  if (google.scores) {
    CACHE.set(cacheKey, { at: now, scores: google.scores, estimated: false });
    return respond(realPayload(u.toString(), strategy, google.scores, new Date(now).toISOString()));
  }

  // Google failed: prefer the last real measurement we have, clearly marked as stale.
  if (entry && !entry.estimated) {
    return respond(realPayload(u.toString(), strategy, entry.scores, new Date(entry.at).toISOString(), {
      source: 'cache', cached: true, stale: true,
      reason: `${google.reason} Showing the last successful Lighthouse run instead (measured ${new Date(entry.at).toISOString().slice(0, 16).replace('T', ' ')} UTC).`,
    }));
  }

  // Nothing real cached: compute a local estimate from the page HTML.
  try {
    const est = await localEstimate(u, strategy);
    CACHE.set(cacheKey, { at: now, scores: est.scores, estimated: true, diagnostics: est.diagnostics, findings: est.findings });
    return respond({
      url: u.toString(), strategy, scores: est.scores, at: new Date(now).toISOString(),
      estimated: true, source: 'estimate', sourceLabel: sourceLabel('estimate'),
      reason: `${google.reason} The scores below are estimated locally from this page's HTML, not a full Lighthouse run.`,
      diagnostics: est.diagnostics, findings: est.findings,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return respond({
      url: u.toString(), strategy, scores: NO_SCORES, at: new Date(now).toISOString(),
      estimated: true, source: 'degraded', sourceLabel: sourceLabel('degraded'),
      reason: `${google.reason} The page could not be fetched for a local estimate either (${msg.slice(0, 140)}). Check the URL is public and try again, or add PAGESPEED_API_KEY for your own quota.`,
    });
  }
}

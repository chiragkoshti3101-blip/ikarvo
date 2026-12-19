/**
 * Local PageSpeed fallback.
 *
 * Pure functions only (no imports, no network) so the estimation logic can be unit-tested
 * deterministically in isolation. The API route feeds in the HTML it already fetched and
 * these functions derive Lighthouse-style 0–100 scores from signals that are actually
 * measurable in that HTML plus the measured time-to-first-byte.
 *
 * These are ESTIMATES, not Lighthouse runs: no JavaScript is executed and no real field data
 * exists here. The route marks every payload built from this module with `estimated: true`
 * and a human-readable `reason`, and the UI must label it. Absolute accuracy is deliberately
 * not claimed — ordering (a heavy page scores lower than a lean one) is what matters.
 */

export type Strategy = 'mobile' | 'desktop';

export type Scores = {
  performance: number | null;
  accessibility: number | null;
  bestPractices: number | null;
  seo: number | null;
};

export type Diagnostics = {
  /** Bytes of the HTML document itself (not sub-resources). */
  htmlBytes: number;
  imageCount: number;
  /** Best-effort bytes for images: measured HEAD content-lengths plus a default for unmeasured ones. */
  imageBytes: number | null;
  /** How many images were actually measured (the rest use the default assumption). */
  imagesMeasured: number;
  scriptCount: number;
  externalScripts: number;
  /** External scripts in the head without async/defer/module: block first paint. */
  renderBlocking: number;
  styleSheets: number;
  fontRequests: number;
  /** Rough count of element nodes (same regexes a crawler would use). */
  domNodes: number;
  /** Time to first byte in milliseconds, as measured by the route. */
  ttfbMs: number;
};

export type PageSample = {
  html: string;
  /** Time to first byte (response headers) in ms. */
  ttfbMs: number;
  status: number;
  strategy: Strategy;
  /** Measured bytes for a sample of images, if the route could HEAD them. */
  imageBytesMeasured?: number | null;
  imagesMeasured?: number;
  /** Content-Length of the HTML response when the server sent one. */
  htmlBytesReported?: number | null;
  secure?: boolean;
};

export type Estimate = {
  scores: Scores;
  diagnostics: Diagnostics;
  findings: string[];
};

/** Per-image assumption when a real byte count could not be measured. Labelled as an estimate. */
export const DEFAULT_IMAGE_BYTES = 120_000;
/** Bytes accepted by the HTML analyser; larger documents are truncated (the score does not improve past this). */
export const MAX_HTML_BYTES = 2_000_000;
/** Real (non-estimated) PageSpeed results stay reusable this long. */
export const REAL_TTL_MS = 6 * 60 * 60 * 1000;
/** Estimated results are reused briefly so a quota-exhausted project does not refetch on every click. */
export const ESTIMATE_TTL_MS = 15 * 60 * 1000;

const clamp = (n: number, lo = 1, hi = 100) => Math.max(lo, Math.min(hi, Math.round(n)));
const bytes = (s: string) => new TextEncoder().encode(s).length;

const strip = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const count = (s: string, re: RegExp) => [...s.matchAll(re)].length;
const metaContent = (html: string, key: string) => {
  const tag = html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, 'i'));
  return tag?.[0].match(/content=["']([^"']*)["']/i)?.[1]?.trim() ?? '';
};
const hasAttr = (tag: string, name: string) => new RegExp(`\\b${name}(?:=["'][^"']*["'])?`, 'i').test(tag);

export type HtmlFacts = {
  htmlBytes: number;
  imageCount: number;
  imagesMissingAlt: number;
  scriptCount: number;
  externalScripts: number;
  renderBlocking: number;
  styleSheets: number;
  fontRequests: number;
  inlineStyles: number;
  domNodes: number;
  wordCount: number;
  title: string;
  description: string;
  h1Count: number;
  canonical: boolean;
  ogTitle: boolean;
  ogImage: boolean;
  lang: boolean;
  viewport: boolean;
  structuredData: boolean;
  noindex: boolean;
  documentWrite: boolean;
  deprecatedTags: number;
  unlabeledInputs: number;
  titleLength: number;
  descriptionLength: number;
};

/** Extract the measurable signals from an HTML document. Deterministic: same input, same output. */
export function analyseHtml(rawHtml: string): HtmlFacts {
  const html = rawHtml.slice(0, MAX_HTML_BYTES);
  const noScripts = html.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  const body = noScripts.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const head = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const headNoScripts = head.replace(/<script[\s\S]*?<\/script>/gi, ' ');

  const scriptTags = [...html.matchAll(/<script\b[^>]*>/gi)].map(m => m[0]);
  const externalScripts = scriptTags.filter(t => hasAttr(t, 'src'));
  const renderBlocking = externalScripts.filter(t => !hasAttr(t, 'async') && !hasAttr(t, 'defer') && !/type=["']module["']/i.test(t) && !/\btype=["'](?:application\/(?:ld\+)?json)["']/i.test(t)).length;
  const linkTags = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]);
  const styleSheets = linkTags.filter(t => /rel=["'][^"']*stylesheet/i.test(t)).length;
  const fontRequests = linkTags.filter(t => /rel=["'][^"']*(?:preload|prefetch)["']/i.test(t) && /\.(?:woff2?|ttf|otf)(?:[?"']|$)/i.test(t)).length
    + count(html, /@font-face/gi);
  const imgTags = [...body.matchAll(/<img\b[^>]*>/gi)].map(m => m[0]);
  const imagesMissingAlt = imgTags.filter(t => !/\balt=["'][^"']*\S[^"']*["']/i.test(t)).length;
  const inputTags = [...body.matchAll(/<(?:input|select|textarea)\b[^>]*>/gi)].map(m => m[0]).filter(t => !/type=["'](?:hidden|submit|button|image|reset)["']/i.test(t));
  const labelledIds = new Set([...body.matchAll(/<label\b[^>]*\bfor=["']([^"']+)["']/gi)].map(m => m[1]));
  const unlabeledInputs = inputTags.filter(t => {
    if (hasAttr(t, 'aria-label') || hasAttr(t, 'aria-labelledby') || hasAttr(t, 'title')) return false;
    const id = t.match(/\bid=["']([^"']+)["']/i)?.[1];
    return !id || !labelledIds.has(id);
  }).length;
  const text = strip(body.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? body);
  const title = strip(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const description = metaContent(html, 'description');
  const robots = `${metaContent(html, 'robots')} ${metaContent(html, 'googlebot')}`.toLowerCase();

  return {
    htmlBytes: html.length === rawHtml.length ? bytes(html) : bytes(rawHtml),
    imageCount: imgTags.length,
    imagesMissingAlt,
    scriptCount: scriptTags.length,
    externalScripts: externalScripts.length,
    renderBlocking,
    styleSheets,
    fontRequests,
    inlineStyles: count(body, /<style\b/gi),
    domNodes: count(body, /<[a-z][a-z0-9-]*\b/gi),
    wordCount: text.split(/\s+/).filter(Boolean).length,
    title,
    description,
    h1Count: count(body, /<h1\b/gi),
    canonical: /<link[^>]+rel=["']canonical["']/i.test(headNoScripts),
    ogTitle: !!metaContent(html, 'og:title'),
    ogImage: !!metaContent(html, 'og:image'),
    lang: /<html[^>]+lang=["'][^"']+/i.test(html),
    viewport: /<meta[^>]+name=["']viewport["']/i.test(headNoScripts),
    structuredData: /application\/ld\+json/i.test(html),
    noindex: /\bnoindex\b/.test(robots),
    documentWrite: /document\.write\s*\(/i.test(html),
    deprecatedTags: count(body, /<(?:center|font|marquee|blink)\b/gi),
    unlabeledInputs,
    titleLength: title.length,
    descriptionLength: description.length,
  };
}

/**
 * Total image bytes: measured HEAD bytes + DEFAULT_IMAGE_BYTES for each unmeasured image.
 * Returns null when the page has no images at all (so "image weight" never penalises an image-free page).
 */
export function estimateImageBytes(imageCount: number, measuredBytes?: number | null, measuredCount = 0): { bytes: number | null; measured: number } {
  if (imageCount <= 0) return { bytes: null, measured: 0 };
  const measured = Math.max(0, Math.min(measuredCount, imageCount));
  const measuredSum = Math.max(0, measuredBytes ?? 0);
  return { bytes: Math.round(measuredSum + (imageCount - measured) * DEFAULT_IMAGE_BYTES), measured };
}

/** Human-readable findings, ordered by likely impact. Used for the "why this estimate" list in the UI. */
function buildFindings(f: HtmlFacts, d: Diagnostics): string[] {
  const out: string[] = [];
  if (d.ttfbMs > 800) out.push(`Slow first byte: ${d.ttfbMs.toLocaleString()} ms`);
  if (d.htmlBytes > 300_000) out.push(`Large HTML document: ${Math.round(d.htmlBytes / 1024).toLocaleString()} KB`);
  if (d.imageBytes && d.imageBytes > 1_000_000) out.push(`Heavy images: about ${(d.imageBytes / 1_048_576).toFixed(1)} MB across ${d.imageCount} images (${d.imagesMeasured} measured, rest assumed)`);
  if (d.renderBlocking > 0) out.push(`${d.renderBlocking} render-blocking script${d.renderBlocking === 1 ? '' : 's'}`);
  if (d.styleSheets > 4) out.push(`${d.styleSheets} stylesheets`);
  if (d.fontRequests > 2) out.push(`${d.fontRequests} webfont request${d.fontRequests === 1 ? '' : 's'} (preloads or @font-face)`);
  if (d.domNodes > 2500) out.push(`Large DOM: about ${d.domNodes.toLocaleString()} element-like tags`);
  if (f.imagesMissingAlt > 0) out.push(`${f.imagesMissingAlt} image${f.imagesMissingAlt === 1 ? '' : 's'} without alt text`);
  if (!f.viewport) out.push('No mobile viewport meta tag');
  if (!f.lang) out.push('No html lang attribute');
  if (!f.title) out.push('Missing title tag');
  else if (f.titleLength < 15 || f.titleLength > 65) out.push(`Title length ${f.titleLength} chars (aim 30–60)`);
  if (!f.description) out.push('No meta description');
  if (f.h1Count === 0) out.push('No H1 heading');
  if (f.noindex) out.push('Page is marked noindex');
  if (f.unlabeledInputs > 0) out.push(`${f.unlabeledInputs} form field${f.unlabeledInputs === 1 ? '' : 's'} without a visible label`);
  return out.slice(0, 8);
}

/**
 * Derive Lighthouse-style scores from measured HTML facts. Deterministic and dependency-free.
 * `sample.strategy === 'mobile'` applies a heavier penalty, mirroring Lighthouse's mobile profile.
 */
export function scorePage(sample: PageSample): Estimate {
  const f = analyseHtml(sample.html);
  const img = estimateImageBytes(f.imageCount, sample.imageBytesMeasured, sample.imagesMeasured);
  const diagnostics: Diagnostics = {
    htmlBytes: Math.max(f.htmlBytes, sample.htmlBytesReported ?? 0),
    imageCount: f.imageCount,
    imageBytes: img.bytes,
    imagesMeasured: img.measured,
    scriptCount: f.scriptCount,
    externalScripts: f.externalScripts,
    renderBlocking: f.renderBlocking,
    styleSheets: f.styleSheets,
    fontRequests: f.fontRequests,
    domNodes: f.domNodes,
    ttfbMs: Math.max(0, Math.round(sample.ttfbMs)),
  };
  const mobile = sample.strategy === 'mobile';

  // --- Performance -------------------------------------------------------
  let raw = 100;
  const d = diagnostics;
  if (d.ttfbMs > 2500) raw -= 30; else if (d.ttfbMs > 1500) raw -= 20; else if (d.ttfbMs > 800) raw -= 10; else if (d.ttfbMs > 400) raw -= 4;
  if (d.htmlBytes > 750_000) raw -= 15; else if (d.htmlBytes > 300_000) raw -= 9; else if (d.htmlBytes > 150_000) raw -= 4;
  if (d.imageBytes != null) {
    if (d.imageBytes > 4_000_000) raw -= 20; else if (d.imageBytes > 2_000_000) raw -= 12; else if (d.imageBytes > 1_000_000) raw -= 6; else if (d.imageBytes > 500_000) raw -= 3;
  }
  if (d.imageCount > 50) raw -= 8; else if (d.imageCount > 25) raw -= 4;
  if (d.renderBlocking > 8) raw -= 18; else if (d.renderBlocking > 4) raw -= 12; else if (d.renderBlocking > 1) raw -= 6; else if (d.renderBlocking === 1) raw -= 3;
  if (d.styleSheets > 8) raw -= 6; else if (d.styleSheets > 4) raw -= 3;
  if (d.fontRequests > 4) raw -= 5; else if (d.fontRequests > 2) raw -= 2;
  if (d.domNodes > 5000) raw -= 12; else if (d.domNodes > 2500) raw -= 6; else if (d.domNodes > 1200) raw -= 2;
  if (!sample.secure && sample.status > 0) raw -= 3;
  // Mobile Lighthouse throttles CPU/network, so the same page scores lower: scale the loss, not the score.
  // An error response is not a normal page; cap its performance score rather than pretending it is fast.
  const perfLoss = (100 - raw) * (mobile ? 1.25 : 1);
  const performance = clamp(Math.min(100 - perfLoss, sample.status >= 400 ? 45 : 100));

  // --- Accessibility -----------------------------------------------------
  let acc = 100;
  if (!f.lang) acc -= 8;
  if (!f.viewport) acc -= 10;
  if (!f.title) acc -= 10;
  if (d.imageCount > 0) acc -= Math.min(30, Math.round((f.imagesMissingAlt / d.imageCount) * 40));
  acc -= Math.min(20, f.unlabeledInputs * 3);
  if (f.h1Count === 0) acc -= 6; else if (f.h1Count > 1) acc -= 3;
  if (f.documentWrite) acc -= 5;
  const accessibility = clamp(acc);

  // --- Best practices ----------------------------------------------------
  let bp = 100;
  if (!sample.secure && sample.status > 0) bp -= 30;
  if (f.documentWrite) bp -= 10;
  bp -= Math.min(10, f.deprecatedTags * 3);
  if (d.htmlBytes > 750_000) bp -= 8;
  if (!f.viewport) bp -= 5;
  if (f.imagesMissingAlt > 0) bp -= Math.min(8, Math.round((f.imagesMissingAlt / Math.max(1, d.imageCount)) * 8));
  const bestPractices = clamp(bp);

  // --- SEO ---------------------------------------------------------------
  let seo = 100;
  if (!f.title) seo -= 20; else if (f.titleLength < 15 || f.titleLength > 65) seo -= 6;
  if (!f.description) seo -= 15; else if (f.descriptionLength < 50 || f.descriptionLength > 180) seo -= 5;
  if (f.h1Count === 0) seo -= 12; else if (f.h1Count > 1) seo -= 4;
  if (!f.canonical) seo -= 6;
  if (!f.ogTitle) seo -= 5;
  if (!f.ogImage) seo -= 4;
  if (!f.lang) seo -= 5;
  if (!f.viewport) seo -= 8;
  if (!f.structuredData) seo -= 4;
  if (f.noindex) seo -= 25;
  if (f.wordCount < 120) seo -= 8;
  if (!sample.secure && sample.status > 0) seo -= 5;
  const seoScore = clamp(seo);

  return { scores: { performance, accessibility, bestPractices, seo: seoScore }, diagnostics, findings: buildFindings(f, diagnostics) };
}

/** Placeholder scores for when even the local page fetch failed (never a 503). */
export const NO_SCORES: Scores = { performance: null, accessibility: null, bestPractices: null, seo: null };

export type CacheEntry = { at: number; scores: Scores; estimated: boolean };

/**
 * Decide what a module-level cache entry is worth right now.
 * - `fresh-real`: a real PageSpeed result inside REAL_TTL_MS → serve without calling Google.
 * - `fresh-estimate`: a recent local estimate → serve without refetching.
 * - `stale`: older than its TTL (or real result expired) → try Google again, keep as fallback.
 * - `miss`: nothing cached.
 */
export function cacheState(entry: CacheEntry | null | undefined, now = Date.now(), realTtlMs = REAL_TTL_MS, estimateTtlMs = ESTIMATE_TTL_MS): 'fresh-real' | 'fresh-estimate' | 'stale' | 'miss' {
  if (!entry || typeof entry.at !== 'number' || !Number.isFinite(entry.at)) return 'miss';
  const age = now - entry.at;
  if (age < 0) return entry.estimated ? 'fresh-estimate' : 'fresh-real';
  if (entry.estimated) return age < estimateTtlMs ? 'fresh-estimate' : 'stale';
  return age < realTtlMs ? 'fresh-real' : 'stale';
}

/** Human label for where a set of scores came from. The UI shows this verbatim. */
export function sourceLabel(source: 'pagespeed' | 'cache' | 'estimate' | 'degraded'): string {
  return source === 'pagespeed' ? 'Live Lighthouse run' : source === 'cache' ? 'Last Lighthouse run (cached)' : source === 'estimate' ? 'Local estimate' : 'Unavailable';
}

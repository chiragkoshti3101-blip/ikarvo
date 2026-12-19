/** Source tracking + deterministic citation for CMO chat. Pure (no Next/AI imports) so it can be unit-tested. */
export type SourceKind = 'competitor' | 'console' | 'page' | 'search' | 'community' | 'backlink';
export type Source = { title: string; url: string; kind: SourceKind; rank?: number; verified?: boolean; note?: string };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const absUrl = (u: string) => (/^https?:\/\//i.test(u) ? u : '');
const bare = (u: string) => u.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase();

export function hostOfUrl(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
}

type HitLike = { title: string; url: string };
const hits = (v: unknown): HitLike[] => (Array.isArray(v) ? v : []).map(rec)
  .map(o => ({ title: str(o.title, 160), url: absUrl(str(o.url, 400)) })).filter(h => h.url);

/** Turn one raw tool result into citable sources. Competitor rows keep their ranked order and verified flag. */
export function sourcesFromTool(name: string, result: unknown): Source[] {
  if (name === 'find_competitors') {
    const comps = rec(result).competitors;
    return (Array.isArray(comps) ? comps : []).map(rec).map((o, i) => {
      const domain = bare(str(o.domain, 300));
      return { title: str(o.name, 160) || domain, url: domain ? `https://${domain}` : '', kind: 'competitor' as const, rank: i, verified: o.verified === true, note: str(o.why, 240) };
    }).filter(s => s.url);
  }
  if (name === 'read_site') {
    const o = rec(result); const url = absUrl(str(o.url, 500));
    return url ? [{ title: str(o.title, 160) || hostOfUrl(url), url, kind: 'page' as const }] : [];
  }
  if (name === 'web_search' || name === 'backlink_search') return hits(result).map(h => ({ ...h, kind: name === 'web_search' ? 'search' as const : 'backlink' as const }));
  if (name === 'community_search') return hits(result).map(h => ({ ...h, kind: 'community' as const }));
  if (name === 'search_console') {
    // The connection itself is the source: a Search Console performance report, not a web page.
    const o = rec(result); if (o.connected !== true) return [];
    const url = absUrl(str(o.source, 500)); if (!url) return [];
    return [{ title: `Google Search Console — ${str(o.site, 160) || hostOfUrl(url)}`, url, kind: 'console' as const, note: 'Connected account data' }];
  }
  return [];
}

const PRIORITY: Record<SourceKind, number> = { competitor: 0, console: 0, page: 1, search: 2, community: 3, backlink: 4 };
export { PRIORITY };
/** Low-value citation hosts/paths: only used to fill the list when there is nothing better (never before real pages). */
const WEAK_HOST = /(^|\.)(g2|capterra|producthunt|crunchbase|wikipedia|linkedin|youtube|twitter|x|medium|facebook|instagram|reddit)\.(com|org|co)$|(^|\.)apps\.apple\.com$|(^|\.)play\.google\.com$/i;
const WEAK_PATH = /^\/(blog|blogs|articles?|best|best-of|news|posts?|listicles?|reviews?|roundups?)(\/|$)/i;
function weak(s: Source): boolean {
  if (s.kind === 'competitor' || s.kind === 'console') return false;
  const host = hostOfUrl(s.url); if (WEAK_HOST.test(host)) return true;
  try { return WEAK_PATH.test(new URL(s.url).pathname); } catch { return false; }
}

/** How many distinct URL hosts the reply already shows. */
export function citedHosts(reply: string): Set<string> {
  const out = new Set<string>();
  for (const m of reply.match(/https?:\/\/[^\s)\]"'>]+/gi) ?? []) { const h = hostOfUrl(m); if (h) out.add(h); }
  return out;
}

/** Rank and dedupe by host: competitor domains and fetched pages first, then pages the reply itself mentions. */
export function pickSources(reply: string, sources: Source[], selfDomain = '', max = 4): Source[] {
  const self = bare(selfDomain); const text = reply.toLowerCase(); const cited = citedHosts(reply);
  const ranked = sources.map((s, i) => {
    const host = hostOfUrl(s.url); if (!host) return null;
    if (self && (host === self || host.endsWith('.' + self) || self.endsWith('.' + host))) return null;
    const title = s.title.toLowerCase();
    return { source: s, host, i, mentioned: title.length > 1 && text.includes(title) };
  }).filter((x): x is { source: Source; host: string; i: number; mentioned: boolean } => x !== null);
  ranked.sort((a, b) => PRIORITY[a.source.kind] - PRIORITY[b.source.kind]
    || Number(b.mentioned) - Number(a.mentioned)
    || Number(b.source.verified === true) - Number(a.source.verified === true)
    || (a.source.rank ?? a.i) - (b.source.rank ?? b.i)
    || a.i - b.i);
  const seen = new Set<string>(); const out: Source[] = [];
  const good = ranked.filter(r => !weak(r.source)); const fallback = ranked.filter(r => weak(r.source));
  for (const r of good) {
    if (cited.has(r.host) || seen.has(r.host)) continue;
    seen.add(r.host); out.push(r.source);
    if (out.length >= max) return out;
  }
  // Directories/blog listicles only pad the list when there are fewer than 3 solid sources.
  for (const r of fallback) {
    if (out.length >= Math.min(3, max)) break;
    if (cited.has(r.host) || seen.has(r.host)) continue;
    seen.add(r.host); out.push(r.source);
  }
  return out;
}

/**
 * If a tool-grounded reply cites fewer than 2 distinct hosts, append a deterministic Sources section.
 * Replies that already cite 2+ URLs are returned byte-identical.
 */
export function appendSources(reply: string, sources: Source[], selfDomain = ''): string {
  if (!reply.trim() || citedHosts(reply).size >= 2) return reply;
  const picked = pickSources(reply, sources, selfDomain);
  if (!picked.length) return reply;
  const lines = picked.map(s => `- ${str(s.title, 120) || hostOfUrl(s.url)} — ${s.url}`);
  return `${reply.trimEnd()}\n\n**Sources**\n${lines.join('\n')}`;
}

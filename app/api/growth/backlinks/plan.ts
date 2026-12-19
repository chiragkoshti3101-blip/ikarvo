/**
 * Plain web-search footprints for backlink discovery and a deterministic, non-AI fallback plan.
 *
 * Serper's free tier rejects advanced query patterns (quotes, intitle:, inurl:, OR, -site:), which
 * used to bubble up as a 502 on /api/growth/backlinks. Everything here is therefore a plain keyword
 * query, and the plan is model-free: templated link opportunities derived from the topic, clearly
 * marked unverified, so the tab always has something honest and actionable to show.
 *
 * Import-free on purpose so the fallback can be unit-tested with plain `node` (type stripping).
 */

export type Opportunity = {
  title: string;
  url: string;
  snippet: string;
  play: string;
  domain: string;
  query: string;
  /** True only for hits that came from a live search and resolved to a real hostname. */
  verified: boolean;
  /** True for fallback plan items: a suggested move, not a verified site. */
  unverified?: boolean;
};

export type QueryPlay = { query: string; play: string };

/** Minimal shape of a search hit; kept structural so this module stays import-free for node tests. */
export type SearchHit = { title: string; url: string; snippet: string };
export type QueryResult = { query: string; play: string; hits: SearchHit[] };

/** Hosts that are community/aggregator pages, never a link target for a pitch. */
export const SKIP_HOST = /(^|\.)(reddit|youtube|youtu|facebook|instagram|linkedin|x|twitter|tiktok|pinterest|quora|amazon|wikipedia|medium|substack)\.com$/i;

/** Drop anything that could be read as a search operator; free-plan Serper rejects those patterns. */
export function cleanTerm(raw: unknown, max = 90): string {
  return String(raw ?? '')
    .replace(/[^\p{L}\p{N}\s&+-]/gu, ' ') // strips quotes, colons, brackets: search operators
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/(^|\s)-+/g, '$1') // no leading minus (the "exclude" operator)
    .replace(/-+(\s|$)/g, '$1')
    .trim();
}

/**
 * The live-search footprints. Only plain keyword queries: no quotes, no intitle:/inurl:/site:,
 * no OR, no leading minus. Each maps to the play it is looking for.
 */
export function plainQueries(topic: string, competitors: string[] = []): QueryPlay[] {
  const t = cleanTerm(topic);
  if (!t) return [];
  const qs: QueryPlay[] = [
    { query: `write for us ${t}`, play: 'Guest post' },
    { query: `${t} guest post`, play: 'Guest post' },
    { query: `${t} resources`, play: 'Resource page' },
    { query: `best ${t} tools`, play: 'Listicle' },
    { query: `${t} directory`, play: 'Directory' },
    { query: `${t} podcast`, play: 'Podcast' },
    { query: `${t} newsletter`, play: 'Newsletter' },
  ];
  for (const c of (Array.isArray(competitors) ? competitors : []).slice(0, 3)) {
    const cc = cleanTerm(c, 60);
    if (cc) qs.push({ query: `alternatives to ${cc}`, play: 'Alternatives list' });
  }
  for (const c of (Array.isArray(competitors) ? competitors : []).slice(0, 2)) {
    const cc = cleanTerm(c, 60);
    if (cc) qs.push({ query: `${cc} review`, play: 'Review site' });
  }
  return qs;
}

const searchUrl = (query: string) => `https://www.google.com/search?q=${encodeURIComponent(query)}`;

type Template = { play: string; domain: string; title: (t: string) => string; snippet: (t: string) => string; query: (t: string) => string };

const TEMPLATES: Template[] = [
  {
    play: 'Directory', domain: 'Niche directories',
    title: t => `Get listed in 5–10 niche directories for ${t}`,
    snippet: t => `Pick directories your buyers actually browse for ${t} (not link farms), check each is indexed and relevant, then submit the product with a short, specific description.`,
    query: t => `${t} directory`,
  },
  {
    play: 'Resource page', domain: 'Resource pages',
    title: t => `Pitch a resource-page link about ${t}`,
    snippet: t => `Find how-to guides and "useful resources" pages on ${t} and offer one genuinely useful addition (a calculator, checklist or template) before asking for the link.`,
    query: t => `${t} resources`,
  },
  {
    play: 'Guest post', domain: 'Guest-post blogs',
    title: t => `Pitch one guest article about ${t}`,
    snippet: t => `Look for small, active blogs that publish contributors on ${t}; send one customised pitch with a concrete outline and a writing sample.`,
    query: t => `write for us ${t}`,
  },
  {
    play: 'Listicle', domain: 'Listicle roundups',
    title: t => `Get included in "best ${t} tools" roundups`,
    snippet: t => `Find ${t} roundups that already list your competitors, then email the author with a one-line reason your product belongs in the next update.`,
    query: t => `best ${t} tools`,
  },
  {
    play: 'Podcast', domain: 'Podcasts',
    title: t => `Offer a guest spot on ${t} podcasts`,
    snippet: t => `Shortlist 3–5 shows that interview founders or operators in ${t}; pitch a specific 20-minute topic rather than a generic "happy to come on".`,
    query: t => `${t} podcast`,
  },
  {
    play: 'Newsletter', domain: 'Newsletters',
    title: t => `Reach ${t} newsletter readers`,
    snippet: t => `Find ${t} newsletters your buyers read, then ask about a sponsorship or a short contributed tip; start with the smallest, most relevant list.`,
    query: t => `${t} newsletter`,
  },
];

/**
 * Deterministic, model-free plan used when live search errors or returns nothing.
 * Same topic + competitors always produce the same list; every item is clearly unverified.
 */
export function planOpportunities(topic: string, competitors: string[] = []): Opportunity[] {
  const t = cleanTerm(topic);
  if (!t) return [];
  const items: Opportunity[] = TEMPLATES.map(tpl => ({
    title: tpl.title(t), snippet: tpl.snippet(t), play: tpl.play, domain: tpl.domain,
    query: tpl.query(t), url: searchUrl(tpl.query(t)), verified: false, unverified: true,
  }));
  for (const c of (Array.isArray(competitors) ? competitors : []).slice(0, 3)) {
    const cc = cleanTerm(c, 60);
    if (!cc) continue;
    const q = `alternatives to ${cc}`;
    items.push({
      title: `Get listed on "alternatives to ${cc}" pages`, snippet: `Find comparison pages that already rank for ${cc} alternatives and ask to be added with an honest one-line differentiator.`,
      play: 'Alternatives list', domain: 'Alternatives pages', query: q, url: searchUrl(q), verified: false, unverified: true,
    });
  }
  return items.slice(0, 12);
}

/**
 * Keeps only usable link targets from live search results: parses the hostname, drops community and
 * aggregator hosts, the caller's own domain (and its subdomains) and duplicate domains, and keeps the
 * first hit per domain. Deterministic so it can be unit-tested.
 */
export function pickSites(results: QueryResult[], own = ''): Opportunity[] {
  const self = String(own ?? '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').toLowerCase();
  const seen = new Set<string>();
  const out: Opportunity[] = [];
  for (const { query, play, hits } of Array.isArray(results) ? results : []) {
    for (const h of Array.isArray(hits) ? hits : []) {
      let domain: string;
      try { domain = new URL(String(h?.url ?? '')).hostname.replace(/^www\./, '').toLowerCase(); } catch { continue; }
      if (!domain || seen.has(domain) || (self && (domain === self || domain.endsWith(`.${self}`))) || SKIP_HOST.test(domain)) continue;
      seen.add(domain);
      out.push({ title: String(h?.title ?? ''), url: String(h?.url ?? ''), snippet: String(h?.snippet ?? ''), play, domain, query, verified: true });
    }
  }
  return out;
}

/**
 * Strict-ish URL gate for the PageSpeed tab. `normalizeUrl()` alone accepts anything as a hostname
 * (it happily turns "not-a-url" into https://not-a-url), which let an invalid URL reach the estimator
 * and return 200. Here we require a real scheme or a dotted hostname, and reject anything that is
 * obviously not a site address — the caller returns 400 before any upstream work starts.
 *
 * Import-free on purpose so the validation is unit-testable with plain `node` (type stripping).
 */

export type UrlCheck =
  | { ok: true; url: URL }
  | { ok: false; error: string; code: 'invalid_url'; field: 'url' };

const INVALID: UrlCheck = {
  ok: false,
  code: 'invalid_url',
  field: 'url',
  error: 'Enter a valid URL with a domain, for example https://example.com or example.com.',
};

const LABEL = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** True for a dotted hostname (example.com, sub.example.co.uk) or a public IPv4 literal. */
export function isHostname(host: string): boolean {
  const h = host.replace(/\.$/, ''); // tolerate a fully-qualified trailing dot
  if (!h || h.length > 253) return false;
  if (LABEL.test(h)) return true;
  const ip = h.match(IPV4);
  return !!ip && ip.slice(1).every(oct => { const n = Number(oct); return n >= 0 && n <= 255 && String(n) === oct.replace(/^0+(?=\d)/, ''); });
}

/**
 * Validates and normalises a PageSpeed target URL.
 * Accepts `example.com` (assumes https) and full http(s) URLs; rejects everything else.
 */
export function checkPageUrl(raw: unknown, maxLen = 400): UrlCheck {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > maxLen) return INVALID;
  if (/[\s<>{}|\\^`"]/.test(s)) return INVALID; // whitespace/control chars or quotes in the middle
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  let u: URL;
  try { u = new URL(withScheme); } catch { return INVALID; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return INVALID;
  if (u.username || u.password) return INVALID;
  if (!isHostname(u.hostname)) return INVALID;
  return { ok: true, url: u };
}

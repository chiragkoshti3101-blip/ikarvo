import 'server-only';
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

/**
 * Minimal remote MCP client (Streamable HTTP) with a hard SSRF guard.
 *
 * The server URL and bearer token come from the signed-in user, so this is a
 * textbook SSRF surface. Defences, in order:
 *  - https only, no URL credentials, no localhost/.local/.internal names;
 *  - DNS is resolved here and *every* answer must be a public address
 *    (private, loopback, link-local, CGNAT, documentation, multicast and
 *    reserved ranges are rejected for IPv4 and IPv6, including v4-mapped);
 *  - the TCP connection is pinned to a checked address (Host header + TLS
 *    SNI/certificate name stay the hostname), so a second DNS answer at
 *    connect time cannot rebind the request onto a private address;
 *  - redirects are never followed, so the bearer token can never be
 *    forwarded to a different origin — the user is told to paste the final URL;
 *  - response bodies are capped, and the token is scrubbed from error text.
 * The token is used for the single request that carried it and never stored.
 */

export class McpError extends Error { constructor(message: string, public status = 502) { super(message); } }

export type McpTool = {
  name: string; description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
};

const MAX_BODY = 1_000_000;
const PROTOCOL = '2025-03-26';

function privateV4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127) // CGNAT
    || (a === 169 && b === 254) // link-local / cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) // 192.0.0.0/24 special + TEST-NET-1
    || (a === 192 && b === 88 && c === 99)
    || (a === 192 && b === 168)
    // 198.18.0.0/15 (benchmarking) is deliberately allowed: fake-IP DNS proxies
    // (WARP/corporate/sandbox) resolve public names into it, and it is not a LAN range.
    || (a === 198 && b === 51 && c === 100) // TEST-NET-2
    || (a === 203 && b === 0 && c === 113) // TEST-NET-3
    || a >= 224; // multicast + reserved + broadcast
}

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0];
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const p = v4[1].split('.').map(Number);
    if (p.some(n => n > 255)) return null;
    s = `${s.slice(0, -v4[1].length)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':').filter(Boolean) : [];
  const t = tail !== undefined && tail ? tail.split(':').filter(Boolean) : [];
  if (tail === undefined && h.length !== 8) return null;
  if (h.length + t.length > 8) return null;
  const groups = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t].map(x => parseInt(x, 16));
  return groups.length === 8 && groups.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? groups : null;
}

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) return privateV4(ip);
  if (isIP(ip) !== 6) return true;
  const g = expandV6(ip);
  if (!g) return true;
  const [a, b] = g;
  if (g.every(n => n === 0)) return true; // ::
  if (g.slice(0, 7).every(n => n === 0) && g[7] === 1) return true; // ::1
  // IPv4-mapped ::ffff:a.b.c.d and NAT64 64:ff9b::a.b.c.d embed a v4 address: judge that.
  if ((g.slice(0, 5).every(n => n === 0) && g[5] === 0xffff) || (a === 0x64 && b === 0xff9b && g.slice(2, 6).every(n => n === 0))) {
    return privateV4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((a & 0xff00) === 0xff00) return true; // multicast
  if (a === 0x100 && b === 0) return true; // 100::/64 discard-only (first 64 bits 0100:0:0:0)
  if (a === 0x2001 && b === 0x0db8) return true; // documentation
  if (a === 0x2001 && b === 0) return true; // Teredo embeds an IPv4 endpoint
  if (a === 0x2002) return true; // 6to4 embeds an IPv4 endpoint
  if (a === 0x0100) return true;
  return false;
}

/** Validate + normalise a user-supplied MCP endpoint. Throws McpError(400) with a user-facing reason. */
export function normalizeMcpUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`); }
  catch { throw new McpError('Enter the MCP server URL, e.g. https://mcp.example.com/mcp', 400); }
  if (u.protocol !== 'https:') throw new McpError('MCP servers must use https (the bearer token must never travel over plain http).', 400);
  if (u.username || u.password) throw new McpError('Remove the username/password from the URL and use the bearer token field instead.', 400);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(host) || (!host.includes('.') && !isIP(host))) {
    throw new McpError('That host is not a public MCP server address.', 400);
  }
  if (isIP(host) && isPrivateIp(host)) throw new McpError('That address points to a private network and cannot be contacted.', 400);
  u.hash = '';
  return u;
}

export function cleanToken(raw: string): string {
  const t = raw.trim().replace(/^Bearer\s+/i, '');
  if (t.length > 2000 || /[\s\x00-\x1f\x7f]/.test(t)) throw new McpError('That bearer token does not look valid.', 400);
  return t;
}

type Raw = { status: number; headers: Record<string, string>; text: string };

async function pinnedPost(u: URL, body: string, headers: Record<string, string>, timeoutMs: number, token: string): Promise<Raw> {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addresses: { address: string; family: number }[];
  if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
  else {
    try { addresses = await lookup(host, { all: true }); }
    catch { throw new McpError(`Could not resolve ${host}. Check the MCP server URL.`, 502); }
  }
  if (!addresses.length || addresses.some(a => isPrivateIp(a.address))) {
    throw new McpError('That address points to a private network and cannot be contacted.', 400);
  }
  const target = addresses[0];
  const port = u.port ? Number(u.port) : 443;
  return new Promise<Raw>((resolve, reject) => {
    const req = httpsRequest({
      host: target.address, family: target.family, port,
      servername: isIP(host) ? undefined : host,
      path: `${u.pathname}${u.search}`, method: 'POST',
      headers: { Host: u.port ? `${u.hostname}:${u.port}` : u.hostname, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': Buffer.byteLength(body), ...headers },
      timeout: timeoutMs,
    }, res => {
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { req.destroy(); reject(new McpError('The MCP server returned an oversized response (over 1 MB).')); } else chunks.push(c); });
      res.on('end', () => {
        const h: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') h[k.toLowerCase()] = v;
        resolve({ status: res.statusCode ?? 0, headers: h, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new McpError('The MCP server took too long to respond.')); });
    req.on('error', e => reject(new McpError(scrub(`Could not reach the MCP server: ${e.message}`, token))));
    req.end(body);
  });
}

const scrub = (s: string, token: string) => (token ? s.split(token).join('[token]') : s).slice(0, 500);

type Rpc = { result?: unknown; error?: { code?: number; message?: string } };
function parseRpc(raw: Raw, id: number): Rpc {
  const text = raw.text.trim();
  if (!text) return {};
  const candidates: string[] = [];
  if ((raw.headers['content-type'] ?? '').includes('event-stream') || /^data:/m.test(text)) {
    let cur: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('data:')) cur.push(line.slice(5).trim());
      else if (!line.trim() && cur.length) { candidates.push(cur.join('\n')); cur = []; }
    }
    if (cur.length) candidates.push(cur.join('\n'));
  } else candidates.push(text);
  let fallback: Rpc = {};
  for (const c of candidates) {
    try {
      const d = JSON.parse(c) as Rpc & { id?: unknown };
      if (d && typeof d === 'object' && ('result' in d || 'error' in d)) {
        if (d.id === id) return d;
        fallback = d;
      }
    } catch { /* keep scanning events */ }
  }
  return fallback;
}

class Session {
  private sid = ''; private nextId = 1;
  constructor(private u: URL, private token: string) {}
  private headers() {
    return { ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...(this.sid ? { 'Mcp-Session-Id': this.sid, 'MCP-Protocol-Version': PROTOCOL } : {}) };
  }
  async rpc(method: string, params?: Record<string, unknown>, timeoutMs = 20000): Promise<unknown> {
    const id = this.nextId++;
    const raw = await pinnedPost(this.u, JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }), this.headers(), timeoutMs, this.token);
    const sid = raw.headers['mcp-session-id']; if (sid) this.sid = sid;
    if (raw.status === 401 || raw.status === 403) throw new McpError('The MCP server rejected the authorization. Check the bearer token.', 401);
    if (raw.status >= 300 && raw.status < 400) throw new McpError('The MCP server redirected the request. Paste its final https URL (redirects are not followed, so your token is never forwarded).', 400);
    const d = parseRpc(raw, id);
    if (d.error) throw new McpError(scrub(`MCP ${method} failed: ${d.error.message ?? `error ${d.error.code ?? ''}`}`, this.token));
    if (!raw.status || raw.status >= 400) throw new McpError(`MCP ${method} failed (HTTP ${raw.status}).`);
    if (!('result' in d)) throw new McpError(`The MCP server returned no result for ${method}. Is this a Streamable HTTP MCP endpoint?`);
    return d.result;
  }
  async notify(method: string) {
    try { await pinnedPost(this.u, JSON.stringify({ jsonrpc: '2.0', method }), this.headers(), 8000, this.token); } catch { /* best effort */ }
  }
  async open() {
    const info = await this.rpc('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'ikarvo', version: '1.0' } }, 15000) as { serverInfo?: { name?: string; version?: string }; protocolVersion?: string };
    await this.notify('notifications/initialized');
    return info;
  }
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

function sanitizeTool(v: unknown): McpTool | null {
  const t = rec(v); const name = typeof t.name === 'string' ? t.name.slice(0, 128) : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.\-]*$/.test(name)) return null;
  let inputSchema: Record<string, unknown> | undefined;
  if (t.inputSchema && typeof t.inputSchema === 'object') {
    try { if (JSON.stringify(t.inputSchema).length <= 8000) inputSchema = t.inputSchema as Record<string, unknown>; } catch { /* drop */ }
  }
  const a = rec(t.annotations);
  const annotations = Object.fromEntries(['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].filter(k => typeof a[k] === 'boolean').map(k => [k, a[k]])) as McpTool['annotations'];
  return { name, description: typeof t.description === 'string' ? t.description.slice(0, 500) : '', ...(inputSchema ? { inputSchema } : {}), ...(annotations && Object.keys(annotations).length ? { annotations } : {}) };
}

export async function listMcpTools(u: URL, token: string): Promise<{ server: { name?: string; version?: string } | null; protocol: string | null; tools: McpTool[] }> {
  const s = new Session(u, token);
  const info = await s.open();
  const tools: McpTool[] = []; let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const r = rec(await s.rpc('tools/list', cursor ? { cursor } : {}, 15000));
    for (const t of Array.isArray(r.tools) ? r.tools : []) { const clean = sanitizeTool(t); if (clean && !tools.some(x => x.name === clean.name)) tools.push(clean); }
    cursor = typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined;
    if (!cursor || tools.length >= 200) break;
  }
  return { server: info.serverInfo ?? null, protocol: info.protocolVersion ?? null, tools: tools.slice(0, 200) };
}

/** Cap a tools/call result for display: text kept, binary payloads described but never returned. */
export function sanitizeCallResult(v: unknown): { isError: boolean; content: { type: string; text: string }[]; structured?: string; truncated: boolean } {
  const r = rec(v); let budget = 20000; let truncated = false;
  const take = (s: string) => { if (s.length > budget) { truncated = true; const out = s.slice(0, Math.max(0, budget)); budget = 0; return out; } budget -= s.length; return s; };
  const content: { type: string; text: string }[] = [];
  for (const item of (Array.isArray(r.content) ? r.content : []).slice(0, 20)) {
    const c = rec(item); const type = typeof c.type === 'string' ? c.type : 'unknown';
    if (type === 'text') content.push({ type, text: take(typeof c.text === 'string' ? c.text : '') });
    else if (type === 'resource') { const res = rec(c.resource); content.push({ type, text: take(typeof res.text === 'string' ? res.text : `[resource ${typeof res.uri === 'string' ? res.uri.slice(0, 300) : ''}]`) }); }
    else if (type === 'resource_link') content.push({ type, text: `[link ${typeof c.uri === 'string' ? c.uri.slice(0, 300) : ''}]` });
    else content.push({ type, text: `[${type}${typeof c.mimeType === 'string' ? ` ${c.mimeType}` : ''} payload omitted]` });
  }
  let structured: string | undefined;
  if (r.structuredContent !== undefined) { try { structured = take(JSON.stringify(r.structuredContent, null, 2)); } catch { structured = '[unserialisable structured content]'; } }
  return { isError: r.isError === true, content, ...(structured ? { structured } : {}), truncated };
}

export async function callMcpTool(u: URL, token: string, tool: string, args: Record<string, unknown>) {
  const s = new Session(u, token);
  await s.open();
  const result = await s.rpc('tools/call', { name: tool, arguments: args }, 60000);
  return sanitizeCallResult(result);
}

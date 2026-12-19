import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { fail, readJson, str } from '@/lib/http';
import { rateLimit, clientIp } from '@/lib/ratelimit';
import { callMcpTool, cleanToken, listMcpTools, McpError, normalizeMcpUrl } from '@/lib/mcp';
export const runtime = 'nodejs';
export const maxDuration = 90;

/**
 * Remote MCP servers (Streamable HTTP).
 *  - action "list" (default): initialize + tools/list, for the connect test.
 *  - action "call": tools/call, but only when the user confirmed this exact
 *    call in the UI *and* the tool is on their saved allowlist for that
 *    server (checked server-side against their own `mcp` documents in cloud
 *    mode; preview mode has no server store, so the UI's local allowlist flag
 *    plus the explicit confirmation are required instead).
 * The bearer token travels with each request and is never stored or logged.
 * CMO chat may propose allowlisted calls; execution still requires explicit user confirmation here.
 */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const rl = rateLimit(`mcp:${actor.id}:${clientIp(req)}`, 30, 60_000);
  if (!rl.ok) return NextResponse.json({ error: 'Too many MCP requests. Wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } });

  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const action = b.action === 'call' ? 'call' : 'list';
  let u: URL; let token: string;
  try { u = normalizeMcpUrl(str(b.url, 500)); token = cleanToken(str(b.token, 2100)); }
  catch (e) { return e instanceof McpError ? fail(e.status, e.message) : fail(400, 'Enter the MCP server URL.'); }

  try {
    if (action === 'list') {
      const r = await listMcpTools(u, token);
      return NextResponse.json({ ...r, url: u.toString() });
    }

    const tool = str(b.tool, 128);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.\-]*$/.test(tool)) return fail(400, 'Choose a tool to run.');
    if (b.confirm !== true) return fail(400, 'Confirm the tool call before it runs.');
    const args = b.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return fail(400, 'Tool arguments must be a JSON object.');
    if (JSON.stringify(args).length > 32_000) return fail(400, 'Tool arguments are too large (32 KB max).');

    if (actor.supabase) {
      const { data, error } = await actor.supabase.from('mcp').select('data').limit(50);
      if (error) return fail(503, `Could not check your MCP allowlist: ${error.message}`);
      const allowed = (data ?? []).some(row => {
        const d = (row.data ?? {}) as { url?: unknown; allowlist?: unknown };
        if (!Array.isArray(d.allowlist) || !d.allowlist.includes(tool)) return false;
        try { return normalizeMcpUrl(String(d.url ?? '')).toString() === u.toString(); } catch { return false; }
      });
      if (!allowed) return fail(403, `"${tool}" is not on your allowlist for this server. Tick "Allow" next to it in Settings, then run it.`);
    } else if (b.allowlisted !== true) {
      return fail(403, `"${tool}" is not on your allowlist for this server. Tick "Allow" next to it in Settings, then run it.`);
    }

    const result = await callMcpTool(u, token, tool, args as Record<string, unknown>);
    return NextResponse.json({ ok: !result.isError, tool, ...result });
  } catch (e) {
    if (e instanceof McpError) return fail(e.status, e.message);
    return fail(502, 'The MCP request failed. Check the server URL and token.');
  }
}

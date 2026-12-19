import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { normalizeUrl, safeFetch } from '@/lib/site';
import { fail, readJson, str } from '@/lib/http';
import { rateLimit, clientIp } from '@/lib/ratelimit';
export const runtime = 'nodejs';
/**
 * Fetch a SKILL.md-style skill from a URL (GitHub blob/raw, gist, any public page).
 * Installed skills are added to the AI CMO chat context by the client (newest
 * first, ~1,500 chars each, ~3,000 chars total across skills). The fetched text
 * is untrusted third-party content: it is stored as a playbook the user chose,
 * never executed, and the response body is capped before parsing.
 */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const rl = rateLimit(`skills:${actor.id}:${clientIp(req)}`, 20, 60_000);
  if (!rl.ok) return NextResponse.json({ error: 'Too many skill fetches. Wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } });
  const b = await readJson(req); let u: URL; try { u = normalizeUrl(str(b?.url, 500)); } catch { return fail(400, 'Enter a valid URL.'); }
  if (u.username || u.password) return fail(400, 'Remove the username/password from the URL. Only public skills can be installed.');
  if (u.hostname === 'github.com' && u.pathname.includes('/blob/')) u = new URL(`https://raw.githubusercontent.com${u.pathname.replace('/blob/', '/')}`);
  try {
    const { res, url } = await safeFetch(u, 10000); if (!res.ok) return fail(502, `Could not fetch the skill (${res.status}).`);
    // Stream with a hard cap instead of buffering an unbounded body.
    let text = '';
    if (res.body) {
      const reader = res.body.getReader(); const dec = new TextDecoder();
      for (;;) { const { done, value } = await reader.read(); if (done) break; text += dec.decode(value, { stream: true }); if (text.length > 200_000) { await reader.cancel().catch(() => {}); break; } }
      text += dec.decode();
    } else text = (await res.text()).slice(0, 200_000);
    const html = /<html|<!doctype/i.test(text.slice(0, 500));
    if (html) text = text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    text = text.trim();
    if (text.length < 20) return fail(422, 'That URL returned almost no text, so there is no skill to install. Link the raw SKILL.md file.');
    const fm = text.match(/^---\s*([\s\S]*?)\s*---/); const get = (k: string) => fm?.[1].match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '');
    const name = get('name') || text.match(/^#\s+(.+)$/m)?.[1] || url.pathname.split('/').filter(Boolean).slice(-2).join('/') || url.hostname;
    return NextResponse.json({ name: name.slice(0, 100), description: (get('description') || '').slice(0, 300), body: text.slice(0, 20000), url: url.toString(), format: html ? 'page-text' : fm ? 'skill.md' : 'text', truncated: text.length > 20000 });
  } catch (e) { return fail(502, e instanceof Error ? e.message : String(e)); }
}

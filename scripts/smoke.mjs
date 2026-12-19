#!/usr/bin/env node
// Keyless smoke suite. Boots nothing itself: point it at a running server with BASE_URL
// (default http://localhost:3000). Exits non-zero if any check fails, so CI can gate on it.
//
//   npm run smoke                      # against localhost:3000
//   BASE_URL=https://ikarvo.vercel.app npm run smoke
//
// Every check here works with zero credentials. Checks that need a key are asserted to fail
// *cleanly* (503 naming what is missing) rather than to succeed.

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
let pass = 0;
const failures = [];

const results = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; results.push(`  ok    ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); results.push(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

async function get(path, init) {
  const res = await fetch(BASE + path, { redirect: 'manual', ...init });
  const text = await res.text();
  return { status: res.status, text, json: () => { try { return JSON.parse(text); } catch { return null; } } };
}

async function post(path, body) {
  return get(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

const has = (t, s) => t.toLowerCase().includes(s.toLowerCase());

async function main() {
  console.log(`Smoke: ${BASE}\n`);

  // --- Pages render server-side (200) and contain their expected landmark ---
  const pages = [
    ['/', '<'],
    ['/pricing', 'Pricing'],
    ['/app', '<'],
    ['/legal/terms', '<'],
    ['/llms.txt', ''],
  ];
  for (const [path, needle] of pages) {
    const r = await get(path);
    check(`GET ${path} → 200`, r.status === 200, `got ${r.status}`);
    if (needle) check(`GET ${path} contains "${needle}"`, has(r.text, needle));
  }

  // Pricing must show all four public tiers.
  const pricing = await get('/pricing');
  for (const tier of ['Free', 'Starter', 'Pro', 'Agency']) {
    check(`pricing lists ${tier}`, has(pricing.text, tier));
  }

  // --- Status endpoint: booleans only, never secret values ---
  const status = (await get('/api/status')).json();
  check('/api/status returns JSON', !!status);
  check('/api/status has all feature keys', !!status && ['supabase', 'ai', 'github', 'stripe', 'media'].every(k => k in status));
  check('/api/status exposes no API keys', !/sk-|gho_|Bearer |\[SENSITIVE\]/.test(JSON.stringify(status)));
  check('/api/status reports preview flag', status && typeof status.preview === 'boolean');
  const PREVIEW = status?.preview === true;

  // --- Plans: four tiers, credits descending, addons present ---
  const plans = (await get('/api/plans')).json();
  check('/api/plans returns JSON', !!plans);
  const tiers = plans?.plans ?? [];
  check('/api/plans has 4 tiers', tiers.length === 4, `got ${tiers.length}`);
  check('plans ordered by credits', tiers.every((t, i) => i === 0 || t.credits > tiers[i - 1].credits));
  check('every plan has perks', tiers.every(t => Array.isArray(t.perks) && t.perks.length > 0));
  check('/api/plans has addons', Array.isArray(plans?.addons) && plans.addons.length > 0);

  // --- Credits ledger (preview mode only: without a session there is no ledger) ---
  const credits = (await get('/api/credits')).json();
  if (PREVIEW) {
    check('/api/credits returns JSON', !!credits);
    check('/api/credits reports allowance + remaining', typeof credits?.allowance === 'number' && typeof credits?.remaining === 'number');
    check('credits never negative', credits && credits.remaining >= 0);
    check('credits expose the cost table', !!credits?.costs && Object.keys(credits.costs).length > 10);
  } else {
    const c = await get('/api/credits');
    check('/api/credits refuses without a session', [401, 403, 503].includes(c.status), `got ${c.status}`);
  }

  // --- Video gating: free plan must refuse video with a helpful 402 (preview has an implicit free plan) ---
  const vid = await post('/api/media', { kind: 'video', prompt: 'a slow dolly shot of a sunrise over mountains' });
  if (PREVIEW) {
    check('video on free plan → 402', vid.status === 402, `got ${vid.status}`);
    check('video refusal mentions pricing', has(vid.text, 'pricing') || has(vid.text, 'Pro'));
  } else {
    check('video refuses without a session', [401, 403, 503].includes(vid.status), `got ${vid.status}`);
  }

  // --- Unconfigured media fails cleanly with 503, never 500 ---
  const media = await post('/api/media', { kind: 'image', prompt: 'a minimal hero image of a laptop on a desk' });
  check('image without keys → 503 (not 500)', media.status === 503 || (!PREVIEW && [401, 403].includes(media.status)), `got ${media.status}`);
  if (PREVIEW) check('image 503 names the missing var', has(media.text, 'REPLICATE_API_TOKEN') || has(media.text, 'FAL_KEY'));

  // --- Bad input is rejected, not crashed on ---
  const noBody = await post('/api/media', {});
  const shortPrompt = await post('/api/media', { kind: 'image', prompt: 'x' });
  if (PREVIEW) {
    check('empty media body → 400', noBody.status === 400, `got ${noBody.status}`);
    check('too-short prompt → 400', shortPrompt.status === 400, `got ${shortPrompt.status}`);
    const intake = await post('/api/generate', { mode: 'intake', kind: 'web', prompt: 'invoice app for freelancers' });
    check('intake returns 3-5 questions with options', intake.status === 200 && intake.json()?.questions?.length >= 3 && intake.json().questions.length <= 5 && intake.json().questions.every(q => q.options?.length >= 3), `got ${intake.status}`);
    const streamRes = await fetch(BASE + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'landing', prompt: 'landing page for a bakery', stream: true }) });
    const streamText = await streamRes.text();
    check('generate stream is NDJSON with a terminal line', streamText.trim().split('\n').every(l => { try { return !!JSON.parse(l).type; } catch { return false; } }), streamText.slice(0, 120));
  } else {
    // Without a session the auth gate answers first; that is a clean refusal, not a crash.
    check('empty media body refused cleanly', [400, 401, 403, 503].includes(noBody.status), `got ${noBody.status}`);
    check('short prompt refused cleanly', [400, 401, 403, 503].includes(shortPrompt.status), `got ${shortPrompt.status}`);
  }

  // --- Auth-gated routes must not leak when signed out ---
  const account = await get('/api/account/delete', { method: 'POST' });
  check('account delete refuses without auth', [400, 401, 403, 405, 503].includes(account.status), `got ${account.status}`);

  // --- Waitlist + analytics + MCP confirm gate + pricing consistency ---
  const wlBad = await post('/api/waitlist', { email: 'not-an-email' });
  check('waitlist invalid email → 400', wlBad.status === 400, `got ${wlBad.status}`);
  const wl = await post('/api/waitlist', { email: 'smoke@example.com', source: 'smoke', plan: 'pro' });
  check('waitlist valid email accepted or clean 503', [200, 503].includes(wl.status), `got ${wl.status}`);
  const ev = await post('/api/analytics/event', { event: 'pageview', path: '/' });
  check('analytics pageview → 200', ev.status === 200, `got ${ev.status}`);
  const evBad = await post('/api/analytics/event', { event: 'nope', path: '/' });
  check('analytics unknown event → 400', evBad.status === 400, `got ${evBad.status}`);
  if (PREVIEW) {
    const mcpNoConfirm = await post('/api/mcp', { action: 'call', url: 'https://mcp.example.com/mcp', tool: 'x', arguments: {}, confirm: false, allowlisted: true });
    check('mcp call without confirm → 400', mcpNoConfirm.status === 400, `got ${mcpNoConfirm.status}`);
    const mcpNotAllowed = await post('/api/mcp', { action: 'call', url: 'https://mcp.example.com/mcp', tool: 'x', arguments: {}, confirm: true, allowlisted: false });
    check('mcp non-allowlisted → 403', mcpNotAllowed.status === 403, `got ${mcpNotAllowed.status}`);
    const checkout = await post('/api/billing/checkout', { plan: 'agency', cycle: 'annual' });
    check('checkout unconfigured → clean 503', checkout.status === 503, `got ${checkout.status}`);
  }
  const home = await get('/');
  check('landing has waitlist form', has(home.text, 'waitlist'));
  const secRes = await fetch(BASE + '/');
  check('CSP header present', !!secRes.headers.get('content-security-policy'));
  check('X-Frame-Options DENY', secRes.headers.get('x-frame-options') === 'DENY');

  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('\nFailures:\n' + failures.map(f => `  - ${f}`).join('\n'));
    process.exit(1);
  }
}

main().catch(e => { console.error('Smoke run crashed:', e); process.exit(1); });

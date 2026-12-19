#!/usr/bin/env node
// UI regression checks for Build Studio, run in a real browser against a running server.
//
//   npm run smoke:ui                          # against localhost:3000
//   BASE_URL=https://ikarvo.vercel.app npm run smoke:ui
//
// The AI is stubbed at the network layer, so this needs no keys and works on any deployment.
// It guards the bugs that made the studio feel broken:
//   1. sending a prompt on a phone hid the chat + composer behind the preview veil
//   2. a failed first build collapsed the whole workspace back to the landing screen
//   3. the preview toolbar overflowed 390px, widening the page and pushing fixed UI off-screen
//
// Exits 0 and prints a skip notice when playwright-core or a browser is unavailable.

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');

let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { console.log('UI checks skipped: playwright-core is not installed (npm i -D playwright-core).'); process.exit(0); }

const results = [];
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; results.push(`  ok    ${name}`); }
  else { fail++; results.push(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

// Real status from the server, with only what the UI gates on forced on. Keeps the fixture honest
// if the status shape changes, and pins preview mode so data stays in the browser.
const real = await (await fetch(`${BASE}/api/status`)).json().catch(() => null);
if (!real) { console.log(`UI checks skipped: no status at ${BASE}/api/status`); process.exit(0); }
const STATUS = {
  ...real,
  preview: true,
  ai: { ...real.ai, ok: true, missing: [], label: 'AI generation (test)', note: 'test-model via http://test.invalid' },
  github: { ...real.github, ok: true, missing: [] },
  vercel: { ...real.vercel, ok: true, missing: [] },
  supabase: { ...real.supabase, ok: true, missing: [] },
};

const FILES = [
  { path: 'package.json', content: '{"name":"coffee"}' },
  { path: 'preview.html', content: '<!doctype html><html><body><h1>Coffee</h1></body></html>' },
  { path: 'styles.css', content: 'body{margin:0}' },
];
const OK_BODY = JSON.stringify({ files: FILES, model: 'test-model', kind: 'web', tier: 'pro', steps: ['plan', 'build'] });

async function launch() {
  const opts = {};
  if (process.env.UI_CHROMIUM) opts.executablePath = process.env.UI_CHROMIUM;
  try { return await chromium.launch(opts); }
  catch (e) { console.log(`UI checks skipped: no browser available (${String(e.message).split('\n')[0]})`); process.exit(0); }
}

/** Drive one scenario at one viewport. `generate` decides what /api/generate returns. */
async function scenario({ label, width, height, generate }) {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700 });
  const page = await ctx.newPage();
  await page.route('**/api/status', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(STATUS) }));
  await page.route('**/api/credits', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plan: 'free', allowance: 150, used: 0, remaining: 150, resetsAt: null, events: [], costs: {} }) }));
  await page.route('**/api/generate', async r => {
    await new Promise(res => setTimeout(res, 1200)); // keep the "working" state observable
    if (generate === 'fail') return r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'The AI response did not contain a full HTML document. Try again.' }) });
    return r.fulfill({ status: 200, contentType: 'application/json', body: OK_BODY });
  });

  const probe = () => page.evaluate(() => {
    const vis = el => !!el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
    const composer = document.querySelector('.b-composer');
    const cb = composer ? composer.getBoundingClientRect() : null;
    const veil = document.querySelector('.veil');
    const vb = veil && veil.getBoundingClientRect().width > 0 ? veil.getBoundingClientRect() : null;
    const de = document.documentElement;
    return {
      overflow: de.scrollWidth - de.clientWidth,
      pane: document.querySelector('.b-ws')?.getAttribute('data-pane') ?? null,
      workspace: !!document.querySelector('.b-ws'),
      home: !!document.querySelector('.b-home'),
      chatVisible: vis(document.querySelector('.b-chat')),
      composerVisible: vis(composer),
      composerBottom: cb ? Math.round(cb.bottom) : null,
      veilOverComposer: !!(vb && cb && vb.bottom > cb.top && vb.top < cb.bottom && vb.right > cb.left && vb.left < cb.right),
      errorNote: vis(document.querySelector('.note.err')),
      aiTurns: document.querySelectorAll('.b-turn .b-msg.ai').length,
    };
  });

  await page.goto(`${BASE}/app?view=build`, { waitUntil: 'networkidle' });
  const ta = page.locator('#b-prompt-home, #b-prompt').first();
  if (!(await ta.isVisible().catch(() => false))) {
    await page.getByRole('link', { name: /^Build$/ }).first().click().catch(async () => { await page.getByRole('button', { name: /^Build$/ }).first().click(); });
  }
  await ta.waitFor({ state: 'visible', timeout: 20000 });
  await ta.fill('Build me a landing page for a coffee shop with menu and hours');
  await page.locator('.b-send').first().click();
  await page.waitForTimeout(600);
  const during = await probe();

  check(`${label}: no horizontal overflow while working`, during.overflow <= 1, `overflow ${during.overflow}px`);
  check(`${label}: composer stays visible while working`, during.composerVisible);
  check(`${label}: veil never covers the composer`, !during.veilOverComposer);
  if (width < 700) check(`${label}: stays on chat while working (not hidden behind preview)`, during.pane === 'chat' && during.chatVisible, `pane=${during.pane} chat=${during.chatVisible}`);
  if (width >= 700) check(`${label}: both panes visible while working`, during.chatVisible && during.workspace);

  await page.waitForTimeout(3500); // let the stub finish and the UI settle
  const after = await probe();

  check(`${label}: no horizontal overflow after`, after.overflow <= 1, `overflow ${after.overflow}px`);
  if (generate === 'fail') {
    check(`${label}: failed build keeps the workspace (no reset to landing)`, after.workspace && !after.home);
    check(`${label}: failed build shows the error`, after.errorNote);
    check(`${label}: failed build keeps the composer usable`, after.composerVisible);
  } else {
    check(`${label}: a build version is shown`, after.aiTurns >= 1, `turns=${after.aiTurns}`);
    if (width < 700) check(`${label}: reveals the preview once it is ready`, after.pane === 'preview');
  }
  // A toast is fired on success too; it must not widen the page.
  const toastOverflow = await page.evaluate(() => {
    const de = document.documentElement;
    return de.scrollWidth - de.clientWidth;
  });
  check(`${label}: toasts do not widen the page`, toastOverflow <= 1, `overflow ${toastOverflow}px`);

  await browser.close();
}

console.log(`UI checks: ${BASE}\n`);
await scenario({ label: 'mobile 390', width: 390, height: 844, generate: 'ok' });
await scenario({ label: 'mobile 390 failure', width: 390, height: 844, generate: 'fail' });
await scenario({ label: 'desktop 1280', width: 1280, height: 800, generate: 'ok' });

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

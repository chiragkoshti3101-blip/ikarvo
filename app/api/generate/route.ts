import { isTier, type Tier } from '@/lib/tiers';
import { refund } from '@/lib/credits';
import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, AiError } from '@/lib/ai';
import { fail, readJson, str } from '@/lib/http';
import { parseJson } from '@/lib/ai';
import { cleanFiles, KINDS, type AppFile, type Kind } from '@/lib/appfiles';
import { build, stageLabel, type BuildCtx, type StageEvent } from '@/lib/build';
import { aiProvider, tierModel } from '@/lib/aiprovider';
import { validateFiles } from '@/lib/validate';
export const runtime = 'nodejs';
export const maxDuration = 300;

/** Server-side tier config: output budget. Model is resolved per active provider (tierModel),
 *  so a tier never requests a model id the provider cannot run. */
const TIER_CFG: Record<Tier, { maxTokens: number }> = {
  fast: { maxTokens: 8000 }, pro: { maxTokens: 16000 }, max: { maxTokens: 32000 },
};

const SYSTEM = `You are a senior product engineer and designer. Produce one complete, production-quality, standalone HTML document for the user's app.
Rules:
- Output ONLY the HTML document starting with <!doctype html>. No markdown, no commentary.
- All CSS inside <style>, all JS inside <script>. No external JS libraries or build tools. Google Fonts <link> is allowed.
- Distinctive, considered visual design: a deliberate type scale, generous spacing, a restrained palette. Avoid generic purple gradients.
- Semantic, accessible, responsive markup. Interactions must actually work (use localStorage for persistence where useful).
- Use realistic sample data when no backend exists, and never pretend payments or a backend are connected.
- Do not include analytics, trackers, or code that sends data to third parties.`;

const COMMON = `- Distinctive, considered visual design: a deliberate type scale, generous spacing, a restrained palette. Avoid generic purple gradients.
- Use realistic sample data; never pretend payments or a backend are connected. No analytics or trackers.`;
const JSON_OUT = 'Return ONLY a JSON object: {"files":[{"path":"...","content":"..."}, ...]}. No markdown.';

/** One prompt template per project type. Every template returns a file set; web and mobile also carry a previewable artefact. */
const SYSTEMS: Record<Kind, string> = {
  web: `You are a senior full-stack engineer and designer. Produce a full-stack Next.js 15 (App Router, TypeScript) project for the user's request.
${JSON_OUT}
Rules:
- Required: package.json (next, react, react-dom; scripts dev/build/start), tsconfig.json, app/layout.tsx, app/page.tsx, app/globals.css, at least one API route under app/api/**/route.ts, and components under components/.
- Keep server data in a small in-memory or JSON-file store in lib/ with typed helpers, and note env vars in .env.example if any are needed.
- ALSO include preview.html: ONE self-contained HTML document (inline CSS and JS, no external JS) that faithfully renders the main screens of the app with working client-side interactions. It is shown as the live preview.
${COMMON}
- At most 20 files.`,
  mobile: `You are a senior React Native engineer and mobile designer. Produce an Expo (SDK 52) React Native app for the user's request.
${JSON_OUT}
Rules:
- Required: package.json (expo, react, react-native, expo-status-bar; "main": "node_modules/expo/AppEntry.js"), app.json, babel.config.js, and App.js.
- App.js must contain the WHOLE UI with a default export App component and import ONLY from "react", "react-native" and "expo-status-bar". It is previewed in the browser through react-native-web, so do not use native-only modules, navigation libraries or images from the file system. Implement screens/tabs with useState.
- Use StyleSheet.create, SafeAreaView, ScrollView/FlatList, Pressable and TextInput. Design for a 390x844 phone screen with touch-sized targets and a bottom tab bar when there are several screens.
${COMMON}
- At most 8 files.`,
  landing: `You are a senior web designer and front-end engineer. Produce ONE single-page marketing landing page for the user's request.
${JSON_OUT}
Rules:
- Required exactly: index.html, styles.css and main.js. One page only - the nav anchors to sections on the same page, never to other files.
- Long-form landing structure that converts: hero with headline, sub and two CTAs, social proof, 3-4 feature blocks, how it works, testimonial, pricing or offer, FAQ, final CTA and footer. SEO <title> and meta description.
- No build step, no npm packages, no CDNs except a Google Fonts <link>. Forms validate client-side only.
${COMMON}
- At most 6 files.`,
  site: `You are a senior web designer and front-end engineer. Produce a static multi-page marketing website for the user's request.
${JSON_OUT}
Rules:
- Required: index.html plus 2-5 more pages that fit the brief (e.g. features.html, pricing.html, about.html, contact.html), styles.css and main.js.
- Every page links styles.css and main.js with relative paths and shares the same header navigation and footer. No build step, no npm packages, no CDNs except a Google Fonts <link>.
- Strong marketing structure: hero, social proof, feature sections, clear calls to action, SEO <title> and meta description per page. Forms validate client-side only.
${COMMON}
- At most 12 files.`,
};

function extractHtml(content: string) {
  let html = content.replace(/^```(?:html)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const i = html.search(/<!doctype html|<html[\s>]/i);
  if (i > 0) html = html.slice(i);
  if (!/<html[\s>]/i.test(html)) throw new AiError('The AI response did not contain a full HTML document. Try again.');
  return html;
}

/** Clarifying questions before a first build. Deterministic and kind-aware: no AI call, no cost,
 *  always answerable in one tap, always skippable ("Just build it"). */
function intake(kind: Kind, prompt: string) {
  const p = prompt.toLowerCase();
  const qs: { id: string; q: string; options: string[] }[] = [
    { id: 'audience', q: 'Who is this mainly for?', options: ['Customers / public', 'My team (internal)', 'Clients I serve', 'Just me'] },
    { id: 'goal', q: 'What should a visitor do first?', options: kind === 'web' || kind === 'mobile'
      ? ['Sign in and see a dashboard', 'Add / manage items', 'Book or order something', 'Track progress'] 
      : ['Join a waitlist / sign up', 'Book a call or demo', 'Buy / see pricing', 'Just learn about it'] },
    { id: 'look', q: 'What look fits best?', options: ['Clean & minimal', 'Bold & colourful', 'Dark & premium', 'Warm & friendly'] },
  ];
  if (!/login|sign|account|auth|payment|pay|book|dashboard|data/.test(p))
    qs.push({ id: 'features', q: 'Anything it must include?', options: ['Sign-in / accounts', 'Payments', 'Bookings / forms', 'None — keep it simple'] });
  if (kind === 'site' || kind === 'web' || kind === 'mobile')
    qs.push({ id: 'scope', q: 'How big should v1 be?', options: ['One focused screen/page', '3–4 pages/screens', 'Full product with admin'] });
  return qs.slice(0, 5);
}

/** Revision context: manifest of every file + full content of the most relevant ones within budget,
 *  instead of silently slicing the whole project at 60k chars. */
function revisionContext(files: AppFile[], prompt: string, budget = 60000) {
  const words = new Set(prompt.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3));
  const entry = /^(index\.html|app\/page\.tsx|App\.js|preview\.html|styles\.css|app\/globals\.css)$/;
  const scored = files.map(f => ({ f, score: (entry.test(f.path) ? 5 : 0)
    + [...words].filter(w => f.path.toLowerCase().includes(w) || f.content.toLowerCase().includes(w)).length }));
  scored.sort((a, b) => b.score - a.score);
  const included: AppFile[] = []; let used = 0;
  for (const { f } of scored) { if (used + f.content.length > budget && included.length) continue; included.push(f); used += f.content.length; }
  const omitted = files.filter(f => !included.includes(f)).map(f => f.path);
  return { included, omitted };
}

type GenResult = { files: AppFile[]; model: string; kind: Kind; tier: Tier; steps: string[]; notes?: string[];
  validation: ReturnType<typeof validateFiles>; changed?: string[] };

async function generate(kind: Kind, prompt: string, tier: Tier, web: boolean,
  prevFiles: AppFile[] | null, ctx: BuildCtx): Promise<GenResult> {
  const provider = aiProvider();
  if (!provider) throw new AiError('AI generation is coming soon. We will email you when it is switched on for your workspace.', 503);
  const tm = tierModel(provider, tier);
  const cfg = TIER_CFG[tier];
  const extra = web ? '\n\nYou may use real photos from https://images.unsplash.com (hot-linked) where they help.' : '';
  let files: AppFile[]; let model = tm; let steps: string[]; let notes: string[] | undefined; let changed: string[] | undefined;

  if (prevFiles) {
    // Changed-files revision: the model returns only files it changed/added plus deletions;
    // untouched files are kept byte-for-byte instead of being regenerated (and possibly degraded).
    ctx.onStage?.({ stage: 'revise', status: 'start', detail: stageLabel('revise') });
    const { included, omitted } = revisionContext(prevFiles, prompt);
    const built = await chat({ system: SYSTEMS[kind] + extra, temperature: 0.3, maxTokens: cfg.maxTokens, json: true, model: tm, signal: ctx.signal,
      user: `Revise this project. Return ONLY the files you changed or added, plus any deletions — untouched files are kept as-is. ` +
        `Return JSON: {"files":[{"path":"...","content":"..."}],"deleted":["path"]}.\n\nREQUEST:\n${prompt}\n\n` +
        `ALL FILES: ${prevFiles.map(f => f.path).join(', ')}\n` +
        (omitted.length ? `CONTENTS OMITTED (unchanged unless you return them): ${omitted.join(', ')}\n` : '') +
        `\nCURRENT FILE CONTENTS:\n${JSON.stringify(included)}` });
    const out = parseJson<{ files: AppFile[]; deleted?: string[] }>(built.content);
    const edits = cleanFiles(out.files);
    const deleted = new Set((out.deleted ?? []).filter(d => prevFiles.some(f => f.path === d)));
    const map = new Map(prevFiles.filter(f => !deleted.has(f.path)).map(f => [f.path, f]));
    for (const f of edits) map.set(f.path, f);
    files = cleanFiles([...map.values()]); model = built.model; steps = ['revise'];
    changed = [...edits.map(f => f.path), ...[...deleted].map(d => `−${d}`)];
    ctx.onStage?.({ stage: 'revise', status: 'done', detail: stageLabel('revise'), files: changed, model });
  } else {
    const r = await build({ kind, prompt, model: tm, tier, ctx });
    files = r.files; model = r.model ?? tm; steps = r.steps; notes = r.notes;
  }

  // Validation stage: deterministic checks, shown honestly. One repair pass when checks fail
  // (always on Max, and on any tier when a required file is missing).
  ctx.onStage?.({ stage: 'validate', status: 'start', detail: stageLabel('validate') });
  let validation = validateFiles(kind, files);
  ctx.onStage?.({ stage: 'validate', status: validation.ok ? 'done' : 'failed',
    detail: validation.ok ? 'All checks passed' : validation.checks.filter(c => !c.ok).map(c => c.detail).join('; '), model });
  if (!validation.ok && (tier === 'max' || validation.checks[0] && !validation.checks[0].ok)) {
    ctx.onStage?.({ stage: 'repair', status: 'start', detail: stageLabel('repair') });
    try {
      const failures = validation.checks.filter(c => !c.ok).map(c => `${c.name}: ${c.detail}`).join('\n');
      const { included } = revisionContext(files, failures);
      const fixed = await chat({ system: SYSTEMS[kind], temperature: 0.2, maxTokens: cfg.maxTokens, json: true, model: tm, signal: ctx.signal,
        user: `Fix ONLY these validation failures. Return ONLY changed/added files as JSON {"files":[{"path":"...","content":"..."}]}.\n\nFAILURES:\n${failures}\n\nALL FILES: ${files.map(f => f.path).join(', ')}\n\nCONTENTS:\n${JSON.stringify(included)}` });
      const edits = cleanFiles(parseJson<{ files: AppFile[] }>(fixed.content).files);
      const map = new Map(files.map(f => [f.path, f]));
      for (const f of edits) map.set(f.path, f);
      files = cleanFiles([...map.values()]); model = fixed.model; steps = [...steps, 'repair'];
      validation = validateFiles(kind, files);
      ctx.onStage?.({ stage: 'repair', status: validation.ok ? 'done' : 'failed',
        detail: validation.ok ? 'Checks pass after repair' : 'Some checks still fail — shown below', files: edits.map(f => f.path), model });
    } catch { ctx.onStage?.({ stage: 'repair', status: 'failed', detail: 'Repair pass failed — original kept' }); }
  }
  return { files, model, kind, tier, steps, notes, validation, changed };
}

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const body = await readJson(req); if (!body) return fail(400, 'Request body must be JSON.');
  const prompt = str(body.prompt, 6000); const previous = str(body.previousHtml, 40000);
  const kind: Kind | null = KINDS.includes(body.kind as Kind) ? body.kind as Kind : body.multi === true ? 'site' : null;
  const web = body.web === true; const tier: Tier = isTier(body.tier) ? body.tier : 'pro'; const cfg = TIER_CFG[tier];
  if (prompt.length < 4) return fail(400, 'Describe what you want to build.');
  if (body.mode === 'intake') {
    if (!kind) return fail(400, 'Pick a project type first.');
    return NextResponse.json({ questions: intake(kind, prompt), kind });
  }
  let prevFiles: AppFile[] | null = null;
  if (kind && body.previousFiles) { try { prevFiles = cleanFiles(body.previousFiles); } catch (e) { return fail(400, e instanceof Error ? e.message : String(e)); } }
  const limited = await consumeQuota(actor, 30, 'generate'); if (limited) return limited;

  if (kind && body.stream === true) {
    // NDJSON stream of real stage events, then one result (or error) line. Client disconnect aborts the build.
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (o: unknown) => { try { controller.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch { /* closed */ } };
        const ctx: BuildCtx = { signal: req.signal, onStage: (e: StageEvent) => send({ type: 'stage', ...e, at: Date.now() }) };
        try {
          const r = await generate(kind, prompt, tier, web, prevFiles, ctx);
          send({ type: 'result', ...r });
        } catch (e) {
          await refund(actor, 'generate');
          const err = e instanceof AiError ? e : new AiError(e instanceof Error ? e.message : String(e));
          send({ type: 'error', error: err.message, status: err.status, setup: err.status === 503 ? ['AI_API_KEY'] : undefined });
        } finally { try { controller.close(); } catch { /* closed */ } }
      },
    });
    return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
  }

  if (kind) try {
    return NextResponse.json(await generate(kind, prompt, tier, web, prevFiles, { signal: req.signal }));
  } catch (e) { await refund(actor, 'generate'); const err = e instanceof AiError ? e : new AiError(e instanceof Error ? e.message : String(e)); return fail(err.status, err.message, err.status === 503 ? ['AI_API_KEY'] : undefined); }
  try {
    const provider = aiProvider();
    if (!provider) throw new AiError('AI generation is coming soon. We will email you when it is switched on for your workspace.', 503);
    const { content, model } = await chat({ system: SYSTEM, temperature: 0.3, maxTokens: cfg.maxTokens, model: tierModel(provider, tier), signal: req.signal,
      user: previous ? `Revise this app. Keep everything that works unless asked otherwise.\n\nREQUEST:\n${prompt}\n\nCURRENT HTML:\n${previous}` : `Build:\n${prompt}` });
    return NextResponse.json({ html: extractHtml(content), model });
  } catch (e) { await refund(actor, 'generate'); const err = e instanceof AiError ? e : new AiError(String(e)); return fail(err.status, err.message, err.status === 503 ? ['AI_API_KEY'] : undefined); }
}

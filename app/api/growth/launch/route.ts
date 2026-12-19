import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { generateValidated, LAUNCH_TABS, normLaunch } from '@/lib/marketing-validate';
export const runtime = 'nodejs';

const TABS = LAUNCH_TABS.join('|');
/** Launch plan from T-14 to T+14, each task mapped to the Ikarvo tab that does it. */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  // A launch plan with no "what" and no brief is a generic run-sheet with placeholder tasks: reject it.
  if (str(b.what, 500).trim().length < 8 && briefText(b.brief).trim().length < 60) return fail(400, 'Say what is launching (a sentence is enough) or write the strategy brief first, so every task refers to your product.');
  const limited = await consumeQuota(actor, 30, 'launch'); if (limited) return limited;

  const system = `You are a launch manager. ${NO_HYPE} Build a realistic launch run-sheet for a small team. Only channels that fit the product. Return ONLY strict JSON (no prose): {"launchDate":string,"narrative":string (2-3 sentences),"phases":[{"name":string,"window":string,"tasks":[{"day":number,"task":string,"channel":string,"owner":string,"tab":"${TABS}","done_when":string}]}] (at least 3 phases with 6+ tasks in total),"risks":[string] (at least 2),"successMetrics":[{"metric":string,"target":string}] (at least 2)}. day is relative to launch day (0). Targets must be framed as assumptions to validate, not promises.`;
  const user = `Brief:\n${briefText(b.brief)}\nLaunch date: ${str(b.date, 30) || 'in 3 weeks'}\nWhat is launching: ${str(b.what, 500)}\nTeam size: ${str(b.team, 40) || '1-3'}\nBudget: ${str(b.budget, 60) || 'small'}`;

  const r = await generateValidated({
    what: 'launch plan', system, user, maxTokens: 6000,
    generate: a => chat({ ...a, json: true }), parse: parseJson, norm: normLaunch,
  });
  if (!r.ok) { await refund(actor, 'launch'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(r.notes.length ? { notes: r.notes } : {}) });
}

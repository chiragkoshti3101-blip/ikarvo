# Master prompt — beat Okara on AI CMO, Marketing and Integrations

You are the engineering team for **Ikarvo** (Next.js 15 / React 19 / TypeScript / Supabase / Stripe / Vercel, live at https://ikarvo.vercel.app).
Reference product: **Okara** (https://okara.ai) — an AI CMO with ten agents and eighteen integrations. We are not cloning its marketing site; we are making the product underneath it measurably better.

## The three pillars and the bar each must clear

1. **AI CMO** — one home screen that runs the CMO for the user. Every one of these agents must be runnable in one click and must end in a real, saved artifact, never advice text:
   competitors (verified domains + positioning gap), SEO (Search Console + crawl findings + draft fix PRs), GEO/AI-visibility (are we cited by AI search), Reddit/HN (threads with buying intent + drafted replies per-thread), backlinks (real opportunities + outreach drafts), writer (article that passes the existing 3-stage validator), social (X / LinkedIn / Threads / Bluesky / Facebook / Instagram / TikTok drafts per channel limits), UGC video (script → clipped video), Meta ads (paused campaign built from a real audience), influencer outreach.
   Bar: agents reuse the tool layer (`lib/competitors.ts`, `lib/search.ts`, `lib/google.ts`, `app/api/growth/*`) instead of prompting the model for guesses; every run writes a document the user can reopen; the CMO chat answers live-data questions ("my top query this month") from the connected account, citing the connection it used.
2. **Marketing** — the 21-tab surface must be end-to-end: every tab produces a usable output or explains exactly one missing connection with a working fix path. Bar: no dead buttons, no "coming soon", no empty 200 responses, ~60s worst-case generation, quota errors show the friendly retry note, every artifact survives reload.
3. **Integrations** — every row must be in exactly one honest state: **Connected** (proven live, with account label and a Test button), **Configured, not connected** (working Connect flow), or **Needs keys** (exact env names + console link + copy-paste checklist). Google Search Console + GA4 is the flagship: OAuth with webmasters.readonly + analytics.readonly, refresh-token sealed server-side, revoked on disconnect, read-only reports (28d vs previous 28d, top queries/pages/daily, GA4 sessions/users/key events/channels). Bar: a new user can go from Integrations → connected → Analytics report in under two minutes, and every integration can be proven with a live health check.

## Non-negotiables
- Truthful states only. Never render a green pill without a verified token; never show a fake number.
- No AI guard on `AI_API_KEY` — availability comes from `aiProvider()` (`lib/aiprovider.ts`). Production uses `INCEPTION_API_KEY`.
- Provider output is the failure mode: cap character budgets, split long generations, validate and retry once — a truncated answer must never ship as a template.
- Every new API route: `requireActor()`, `fail()` from `lib/http.ts`, `NO_HYPE` copy, no secrets in responses.
- Keep existing design system and CSS classes; mobile 390px must not overflow.
- Verify on the live deployment with Playwright metrics/DOM assertions, not by eyeballing screenshots.

# Ikarvo owner setup — the accounts only you can create

Everything in the app is code-complete. The rows in **Integrations** are honest about what is missing; this page is the checklist for the credentials that a human must register with each provider. You need this once; after that every customer connects their own account with one click.

Rules of thumb: add variables in Vercel → Project → Settings → Environment Variables (Production), then redeploy once with `npx vercel deploy --prod --yes`. Never paste secrets into chat or into the repo.

## 1. Google Search Console + GA4 (the flagship)

Ikarvo ships **product-level OAuth**: you register the Google app once, enter its credentials in the app (Integrations → owner setup → Google), and every customer then only presses **Connect**. Nothing is pasted into env files or Vercel; credentials are sealed (AES-256-GCM) in the owner row of `settings` and resolved server-side before env.

**Already configured on this deployment** (verified end-to-end, pill = Connected, Test = “Read-only access verified against both APIs”):

| Item | Value |
|---|---|
| GCP project | `pixeldoctor` (project number `360731802326`) |
| APIs enabled | Search Console API, Analytics Admin API, Analytics Data API |
| OAuth client | `360731802326-okcidmabmekabfjr7oistonbsuodt3lm.apps.googleusercontent.com` (secret stored sealed in the app, not in git) |
| Redirect URI | `https://ikarvo.vercel.app/api/google/callback` |
| Scopes | `webmasters.readonly`, `analytics.readonly` (`youtube.upload` added only for the YouTube flow) |
| Consent screen | External · app name **Ikarvo** · support email `chiragkoshti0628@gmail.com` · publishing status **Testing** · 1 test user (`chiragkoshti0628@gmail.com`) |

### Reproducing it on another domain (steps you must do once)

1. console.cloud.google.com → select/create the project (e.g. `ikarvo-prod`).
2. APIs & Services → Library → enable **Google Search Console API**, **Google Analytics Admin API**, **Google Analytics Data API**.
3. Google Auth Platform → Branding → External, app name `Ikarvo`, support email, contact email. Audience → add your test users (see limitation below).
4. Google Auth Platform → Clients (or APIs & Services → Credentials) → **Create client → Web application**.
   Authorised redirect URI: `https://<your-domain>/api/google/callback`.
5. In Ikarvo: Integrations → (owner) **Set up Google** → paste Client ID + Client secret → Save. Or `POST /api/integrations/app-credentials` with `{"provider":"google","clientId":"…","clientSecret":"…"}` as the owner. Env vars `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` still work as a fallback for self-hosters, but are not needed.
6. Integrations → Google → **Connect** → pick account (unverified apps: *Advanced → Go to Ikarvo (unsafe)*)→ tick **Select all** → Continue. The pill turns green only after the app has verified read access against both APIs (Test button).
7. Prove the data: Marketing → Analytics shows 28d vs prior 28d from Search Console and GA4 (this deployment: `sc-domain:kynthai.app` + GA4 property “Kynthai”).

### Platform limitation to plan around (cannot be coded away)

The consent screen is **External + Testing**, which Google caps at **100 test users**; anyone else pressing Connect sees *“Access blocked: ikarvo.vercel.app has not completed the Google verification process.”* Fix when you have a real domain for the app:

- Move the app to that domain (or keep `*.vercel.app` and accept test-user-only), add it under **Authorized domains**, verify domain ownership (Search Console DNS/TXT), then **Publish app** and submit for verification of the two sensitive scopes (typically days–weeks).
- Until then: Audience → **Add users** for each pilot customer (up to 100), and keep refreshing. Refresh tokens for Testing apps expire after **7 days** for external users, so pilots must reconnect weekly.
- The app already handles expiry honestly: `invalid_grant` drops the stale connection and the row asks for Connect again — no silent green.

## 2. Meta ads (Facebook / Instagram publishing + campaigns)

Unlike most rows, Meta credentials do **not** need Vercel environment variables: the owner
pastes App ID + App Secret in **Integrations → Meta Ads → App credentials** and they are
sealed (AES-256-GCM) in the database, exactly like Google.

1. Open developers.facebook.com → **Create app**. Name it `Ikarvo`, choose **Other → Business**
   (or "Business" on the current wizard) and pick the business portfolio that owns your Page.
2. In the new app: **Add product → Marketing API**, then **Add product → Facebook Login for Business**.
3. Facebook Login for Business → Settings → **Valid OAuth Redirect URIs**:
   `https://ikarvo.vercel.app/api/meta/callback`
   (copy the exact value shown in the Integrations app-credentials form; it follows `APP_URL`).
4. App settings → Basic: copy **App ID** and **App Secret** into the Integrations form and save.
5. In the app's **App roles**, add yourself as Administrator and any pilot Page owners as Testers.
6. Status stays **Development** while you test: only admins/testers can use it, the app owner's own
   Pages and ad accounts work. Production (arbitrary customers) needs **App Review + Business
   verification** for `ads_management`, `ads_read`, `pages_show_list`, `pages_manage_posts`,
   `business_management` — that is the days-to-weeks step; plan it before a public launch.

Same in-app form works for Vercel; Google is documented in §1.

## 3. Social publishing

Each channel needs its own developer app; the Integrations page names the exact keys per channel:

| Channel | Keys | Redirect / note |
|---|---|---|
| X | `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_BEARER_TOKEN` | callback `/api/publish/social/x` |
| LinkedIn | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | needs `w_member_social` |
| Facebook | `META_APP_ID`, `META_APP_SECRET`, `FACEBOOK_PAGE_ID`, `FACEBOOK_PAGE_TOKEN` | page token |
| Instagram | same Meta app + `INSTAGRAM_BUSINESS_ID` | Business account required |
| TikTok | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | content posting API |
| Threads / Bluesky | `THREADS_*`, `BLUESKY_HANDLE`, `BLUESKY_APP_PASSWORD` | app password for Bluesky |

## 4. CMS auto-publishing

One set of keys per CMS; the row shows them click-to-copy. WordPress needs `WORDPRESS_URL`, `WORDPRESS_USER`, `WORDPRESS_APP_PASSWORD`; Webflow `WEBFLOW_TOKEN` + `WEBFLOW_COLLECTION_ID`; Ghost `GHOST_URL` + `GHOST_ADMIN_KEY`; Sanity `SANITY_PROJECT_ID` + `SANITY_DATASET` + `SANITY_TOKEN`; HubSpot `HUBSPOT_TOKEN`; Wix `WIX_API_KEY` + `WIX_SITE_ID`; Medium `MEDIUM_TOKEN`.

## 5. Billing and email

- Stripe: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (webhook `/api/billing/webhook`).
- Telegram / WhatsApp alerts: `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, `WHATSAPP_TOKEN` + `WHATSAPP_PHONE_ID`.
- Vercel account linking: `VERCEL_CLIENT_ID`, `VERCEL_CLIENT_SECRET` (or let users paste a token).


## Where this deployment stands (verified 2026-11-30)

| Pillar | State |
|---|---|
| AI CMO / ASMO | Live — Inception `mercury-3` (fallbacks `mercury-2`, `mercury-coder-small`), hourly quota + friendly 429, 10 agents, artifacts survive reload. **NVIDIA NIM ready:** add `NVIDIA_API_KEY` (build.nvidia.com) in Vercel env and redeploy to switch AI to `https://integrate.api.nvidia.com/v1` (chain `nvidia/nemotron-3-super-120b-a12b → openai/gpt-oss-120b → nvidia/nemotron-3-nano-30b-a3b`; override with `NVIDIA_MODEL`/`NVIDIA_FALLBACK_MODELS`). Explicit `AI_API_KEY` still wins; removing `NVIDIA_API_KEY` falls back to Mercury. Verify on `/api/status` (provider name + answering model). |
| GEO/AEO | Live — Marketing → AI visibility → **GEO/AEO audit + plan** (also the CMO GEO agent): existing-site crawl/audit evidence, readiness score, fix plan, llms.txt/schema/robots.txt drafts, visibility measurement. No ranking/mention guarantees for any engine. |
| Marketing | Live — strategy, crawl, competitors, AI visibility, Reddit/HN radar, articles, social calendar, backlinks (51 opportunities from live search), 28-day Search Console + GA4 Analytics with real data, weekly report. |
| Integrations | Live — GitHub (@Zeus-Chirag) and Vercel connected via BYO tokens; **Google Search Console + GA4 connected end-to-end** (app credentials saved in-app, sealed in `settings`; connection sealed there too). Build Studio Push/Deploy gate on the real connections. |
| Billing | Code-complete, **needs** `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`. |
| Scheduler | Code-complete, **needs** `SCHEDULER_OWNER_USER_ID` (the owner's Supabase user id) to run `/api/cron/publish`. |
| Meta (ads + pages) | Code-complete, **needs** `META_APP_ID`, `META_APP_SECRET` (owner creates the Meta app; the in-app owner form can store them sealed too). |

Quality gate: `/tmp/qa2/run.mjs` — 22 checks across Integrations, AI CMO, Marketing and regressions (429 copy, artifact persistence, 390px overflow, zero console errors). Last full run: **22 passed, 0 failed**. Run `node /tmp/reset-quota.mjs` before a run that spends AI credits.

Do not set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` in Vercel: the owner-saved values win and env copies only add rotation risk.

## Verify after adding keys

```
curl -s https://ikarvo.vercel.app/api/integrations -H "Cookie: <your session>" | jq '.connections'
curl -s -X POST https://ikarvo.vercel.app/api/integrations/test \
  -H "Cookie: <your session>" -H 'content-type: application/json' \
  -d '{"provider":"google"}' | jq
```

A green pill is only shown after a live provider call succeeds — if a row still says Needs keys, the variable name in the row is the one the server did not find.

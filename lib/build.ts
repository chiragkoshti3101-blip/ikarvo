import 'server-only';
import { chat, parseJson, AiError } from '@/lib/ai';
import { cleanFiles, type AppFile, type Kind } from '@/lib/appfiles';

/**
 * Staged build pipeline. A single call returning 12 files used to be both truncated and mediocre: the model had
 * no design system to follow and no room to finish. Each stage here writes one artefact against a shared, explicit
 * design standard, so the CSS, the markup and the copy agree with each other and every call fits its budget.
 */

type Site = { name: string; tagline: string; description: string; fonts: string };
export type BuildResult = { files: AppFile[]; site: Site; steps: string[]; notes?: string[]; model?: string };

/** Real progress events, emitted as stages actually start/finish — never on a timer. */
export type StageEvent = { stage: string; status: 'start' | 'retry' | 'done' | 'failed'; detail?: string; files?: string[]; model?: string };
export type BuildCtx = { onStage?: (e: StageEvent) => void; signal?: AbortSignal; model?: string };
const STAGE_LABEL: Record<string, string> = {
  brief: 'Naming the brand', design: 'Design system', design2: 'Design system (components)',
  hero: 'Hero section', hero2: 'Page sections', pages: 'Extra pages', polish: 'Polish pass',
  preview: 'Live preview screen', preview2: 'Live preview screen', screens: 'Main screen',
  components: 'Components', data: 'Data + API routes', build: 'Building the app',
  revise: 'Applying your change', validate: 'Checking the result', repair: 'Fixing check failures',
};
export const stageLabel = (s: string) => STAGE_LABEL[s] ?? s;

/** The design standard every stage is held to. Concrete on purpose: vague briefs produce generic output. */
const STANDARD = `DESIGN STANDARD (non-negotiable, this is what separates a premium site from a template):
- Type. Load exactly one approved pairing from Google Fonts with <link rel="preconnect"> + one <link>:
  A) display "Fraunces" (600/700, optical size) + body "Inter" (400/500/600)
  B) display "Instrument Serif" (400) + body "Inter"
  C) display "Sora" (600) + body "Inter"
  D) display "Playfair Display" (600) + body "Source Sans 3"
  Display font only for h1/h2/quotes; UI text is always the body font. Define a fluid scale on :root with clamp():
  --step--1 .. --step-5, ratio at least 1.25 between steps, h1 clamp(2.4rem, 5.5vw, 4.6rem), h2 clamp(1.8rem, 3.4vw, 2.8rem).
  Body 1rem/1.65, measure 62-72ch, headings letter-spacing -.02em to -.035em, text-wrap: balance on headings.
- Space. 4px base unit; tokens --space-1..--space-12. Section vertical padding clamp(72px, 9vw, 136px).
  Content shell --wrap: min(1200px, calc(100% - 2 * clamp(20px, 5vw, 48px))). Rhythm repeats; no random margins.
- Colour. Tokens on :root: --bg, --surface, --surface-2, --text, --muted, --line, --accent, --accent-ink, --ok.
  One accent plus a neutral ramp. Text/background contrast must pass WCAG AA. NO generic indigo/violet hero gradient.
  Depth comes from 1px hairline borders (--line) + two layered shadows (--shadow-1, --shadow-2) and radii 10-20px.
  A single soft radial glow or grain is allowed; not five.
- GraphICS. A page of text is not a page. Required on every build:
  * Hero visual: an inline SVG illustration, an abstract composition, or a CSS product window showing the actual
    interface (window chrome, sidebar, rows, chart, avatars). Never an empty grey box, never a stock-photo placeholder.
  * At least three inline <svg> elements: one hero/illustration, one data-viz (sparkline, bars, ring or gauge) and
    icons in the cards. Stroke currentColor, 1.5 width, aria-hidden on decoration.
  * Depth: a soft radial or conic glow behind the hero, gradient fills on at least two elements, one glass panel
    (backdrop-filter), layered shadows. No flat white page.
-- Motion. Transitions 160-240ms cubic-bezier(.2,.7,.2,1) on transform/opacity/colour. Hover moves at most 2px.
  Ship at least three real animations: @keyframes for entrance (opacity + translateY), float/drift (6-10s ease-in-out
  infinite) and either a marquee or a shimmer; plus data-reveal="up" on section headers with an IntersectionObserver
  in main.js adding .is-visible. Animated stat counters or a typing effect is expected. Everything must read
  correctly with JS off and motion off: wrap animations in @media (prefers-reduced-motion: reduce). Never animate
  layout properties.
- Components. Sticky top nav with backdrop-filter blur + border-bottom, logo + links + one primary CTA, working
  mobile menu under 860px. Hero = eyebrow label, h1 (2 lines max on desktop), sub, two CTAs, proof row (logos/stats).
  Alternate section layouts; do not stack three centred text blocks. Feature cards use inline SVG icons
  (24px, stroke currentColor, 1.5 width) - NEVER emoji as icons. Testimonials carry a real name, role and company.
  Pricing has 3 tiers with one highlighted. FAQ uses <details>/<summary>. Footer has 3-4 labelled columns + legal row.
- Content. Specific and plausible: invent a real-sounding brand, concrete numbers, prices, cities, names. Every
  sentence must be about this business. FORBIDDEN: lorem ipsum, "Your Company", "Brand Name", "placeholder",
  example.com, TODO, "Lorem", bracketed filler like [product].
- Accessibility. Semantic landmarks (header/nav/main/section/footer), one h1, skip link, :focus-visible rings,
  labelled form inputs, alt text on every image, aria-expanded on the mobile menu toggle.
- Responsive. At least three @media breakpoints (1024px, 860px, 560px). Nothing may overflow at 390px wide;
  tap targets >= 44px; grids collapse to one column.
- Forbidden overall: centred-everything page, identical repeated sections, system-font-only typography,
  unstyled default buttons, wall of text with no visual hierarchy.`;


/** Shipped only if the design stage fails twice: a compact but real token-based system, so the build is never unstyled. */
const FALLBACK_CSS = `:root{--bg:#fbfaf8;--surface:#fff;--surface-2:#f4f2ee;--text:#15171b;--muted:#5d6572;--line:#e4e0d8;--accent:#1f6f5c;--accent-2:#dff0ea;--accent-ink:#fff;--ok:#1f7a4d;--warn:#a8631a;--radius:14px;--radius-sm:9px;--shadow-1:0 1px 2px rgba(16,20,28,.06);--shadow-2:0 18px 40px -20px rgba(16,20,28,.28);--step--1:.875rem;--step-0:1rem;--step-1:clamp(1.25rem,2vw,1.5rem);--step-2:clamp(1.6rem,3vw,2.1rem);--step-3:clamp(2rem,4vw,3rem);--step-4:clamp(2.4rem,5.5vw,4.2rem);--wrap:1120px;--pad:clamp(20px,5vw,48px);--font:'Inter',system-ui,-apple-system,'Segoe UI',sans-serif;--font-display:'Fraunces',Georgia,serif;--ease:cubic-bezier(.2,.7,.2,1)}
*,*::before,*::after{box-sizing:border-box}
*{margin:0}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{background:var(--bg);color:var(--text);font:var(--step-0)/1.65 var(--font);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
img,svg{display:block;max-width:100%;height:auto}
a{color:inherit;text-decoration:none}
h1,h2,h3,h4{font-family:var(--font-display);font-weight:600;line-height:1.08;letter-spacing:-.02em;text-wrap:balance}
h1{font-size:var(--step-4);max-width:20ch}
h2{font-size:var(--step-3);max-width:26ch}
h3{font-size:var(--step-1);letter-spacing:-.01em;line-height:1.25}
p{max-width:68ch;text-wrap:pretty}
small,.small{font-size:var(--step--1)}
.muted{color:var(--muted)}
.kicker{font:600 .78rem/1 var(--font);letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.wrap{width:min(var(--wrap),100% - var(--pad)*2);margin-inline:auto}
header{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
nav{display:flex;align-items:center;gap:clamp(14px,2vw,28px);min-height:66px;flex-wrap:wrap}
nav .wordmark{font-family:var(--font-display);font-size:1.15rem;font-weight:700;letter-spacing:-.02em;margin-right:auto}
nav a:not(.wordmark):not(.btn){font-size:var(--step--1);color:var(--muted);transition:color .18s var(--ease)}
nav a:not(.wordmark):not(.btn):hover{color:var(--text)}
main{display:block}
section{padding-block:clamp(56px,8vw,104px);border-top:1px solid var(--line)}
section:first-of-type{border-top:0}
.hero{padding-block:clamp(64px,10vw,132px) clamp(56px,8vw,100px);display:grid;gap:clamp(20px,3vw,32px);align-items:start}
.hero p{font-size:var(--step-1);color:var(--muted);line-height:1.55;max-width:52ch;font-family:var(--font);font-weight:400}
.hero ul.row{list-style:none;padding:0;gap:clamp(12px,2vw,24px)}
.hero ul.row li{display:flex;align-items:center;gap:8px}
.hero ul.row li::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--accent);flex:none}
.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.col{display:grid;gap:18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,246px),1fr));gap:clamp(14px,2vw,22px);margin-top:clamp(24px,3vw,36px)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:clamp(18px,2.4vw,26px);box-shadow:var(--shadow-1);transition:transform .2s var(--ease),box-shadow .2s var(--ease),border-color .2s var(--ease);display:grid;gap:8px;align-content:start}
.card:hover{transform:translateY(-3px);box-shadow:var(--shadow-2);border-color:color-mix(in srgb,var(--line) 55%,var(--accent))}
.card p{font-size:var(--step--1);color:var(--muted);line-height:1.6}
.card strong,.card .price{font-family:var(--font-display);font-size:var(--step-3);font-weight:600;letter-spacing:-.02em;line-height:1}
.price{margin-block:6px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 20px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--text);font:600 .92rem/1 var(--font);cursor:pointer;transition:background .18s var(--ease),color .18s var(--ease),border-color .18s var(--ease),transform .18s var(--ease);text-align:center}
.btn:hover{transform:translateY(-1px);border-color:color-mix(in srgb,var(--line) 40%,var(--accent))}
.btn:active{transform:translateY(0)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn.primary:hover{background:color-mix(in srgb,var(--accent) 88%,#000);border-color:transparent}
.btn.ghost{background:transparent}
a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:6px}
.form{display:grid;gap:12px;max-width:460px;margin-top:20px}
label{display:grid;gap:6px;font-size:var(--step--1);font-weight:600}
input,textarea,select{width:100%;min-height:44px;padding:10px 14px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--surface);color:var(--text);font:inherit;font-size:var(--step-0);transition:border-color .18s var(--ease),box-shadow .18s var(--ease)}
input:hover,textarea:hover{border-color:color-mix(in srgb,var(--line) 50%,var(--muted))}
input:focus,textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-2)}
textarea{min-height:120px;resize:vertical}
.badge{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:var(--surface-2);border:1px solid var(--line);font-size:.78rem;font-weight:600;color:var(--muted)}
.badge.ok{background:color-mix(in srgb,var(--ok) 12%,var(--surface));border-color:color-mix(in srgb,var(--ok) 30%,var(--line));color:var(--ok)}
.quote{font-family:var(--font-display);font-size:var(--step-2);line-height:1.35;letter-spacing:-.01em;max-width:30ch}
.quote cite{display:block;margin-top:16px;font:600 var(--step--1)/1.4 var(--font);font-style:normal;color:var(--muted)}
.logos{display:flex;flex-wrap:wrap;align-items:center;gap:clamp(20px,5vw,56px);opacity:.75}
.logos span{font:600 var(--step-1)/1 var(--font-display);letter-spacing:-.02em;color:var(--muted)}
details{border-top:1px solid var(--line);padding-block:18px}
details:first-of-type{border-top:0}
summary{cursor:pointer;font-weight:600;font-family:var(--font-display);font-size:var(--step-1);letter-spacing:-.01em;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:16px}
summary::-webkit-details-marker{display:none}
summary::after{content:"+";font:400 1.4rem/1 var(--font);color:var(--muted);transition:transform .18s var(--ease)}
details[open] summary::after{content:"\u2212"}
details p{margin-top:10px;color:var(--muted);font-size:var(--step--1);line-height:1.65}
footer{border-top:1px solid var(--line);padding-block:clamp(36px,5vw,56px);background:var(--surface)}
footer .wrap{display:grid;gap:24px}
footer .cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:24px}
footer .cols div{display:grid;gap:8px;align-content:start}
footer h4{font:600 .8rem/1 var(--font);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
footer a{font-size:var(--step--1);color:var(--muted);transition:color .18s var(--ease)}
footer a:hover{color:var(--text)}
footer .legal{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;padding-top:20px;border-top:1px solid var(--line);color:var(--muted);font-size:.8rem}
table{width:100%;border-collapse:collapse;font-size:var(--step--1)}
th,td{text-align:left;padding:12px 14px;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--muted);font-size:.78rem;letter-spacing:.06em;text-transform:uppercase}
tbody tr:hover{background:var(--surface-2)}
[data-reveal]{opacity:0;transform:translateY(14px);transition:opacity .6s var(--ease),transform .6s var(--ease)}
[data-reveal].is-visible{opacity:1;transform:none}
.skip{position:absolute;left:-9999px}
.skip:focus{left:12px;top:12px;z-index:99;background:var(--surface);padding:10px 16px;border-radius:var(--radius-sm);border:1px solid var(--line)}
@media (max-width:1024px){:root{--wrap:900px}.hero{grid-template-columns:1fr}}
@media (max-width:860px){nav{min-height:60px;gap:14px}nav a:not(.wordmark):not(.btn):nth-child(n+3){display:none}section{padding-block:clamp(44px,7vw,72px)}}
@media (max-width:560px){:root{--pad:20px}h1{max-width:14ch}.hero{padding-block:44px 40px}nav .btn{width:100%}.row>.btn{flex:1 1 auto}footer .cols{grid-template-columns:1fr 1fr}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}[data-reveal]{opacity:1;transform:none}}

/* ---- marketing visuals: a real hero, motion and depth, not just text ---- */
.site-head{position:sticky;top:0;z-index:40;background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.site-head .wrap{display:flex;align-items:center;gap:24px;min-height:64px}
.site-head nav{display:flex;align-items:center;gap:22px;margin-left:auto}
.site-head nav a{color:var(--muted);font-size:.95rem}
.site-head nav a:hover{color:var(--text)}
.menu-toggle{display:none;margin-left:auto;background:none;border:1px solid var(--line);border-radius:10px;padding:8px;color:var(--text)}
.hero{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:clamp(28px,5vw,64px);align-items:center;padding-block:clamp(56px,8vw,104px)}
.hero-copy h1{font:600 var(--step-4)/1.05 var(--font-display);letter-spacing:-.03em;text-wrap:balance;margin:14px 0 16px}
.lede{font-size:var(--step-1);line-height:1.6;color:var(--muted);max-width:52ch}
.hero .row{display:flex;gap:12px;flex-wrap:wrap;margin-top:26px}
.proof{list-style:none;display:flex;gap:20px;flex-wrap:wrap;margin-top:22px;padding:0;color:var(--muted);font-size:.85rem}
.proof li::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--accent);margin-right:8px;vertical-align:middle}
.hero-visual{position:relative}
.window{background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-2);overflow:hidden;animation:floaty 9s ease-in-out infinite}
.win-bar{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--line);background:var(--surface-2);font-size:.8rem;color:var(--muted)}
.dots{display:inline-flex;gap:5px}
.dots i{width:8px;height:8px;border-radius:50%;background:var(--line);display:block}
.win-pill{margin-left:auto;background:var(--accent-2);color:var(--accent);border-radius:999px;padding:2px 9px;font-size:.72rem;font-weight:600}
.win-body{padding:16px}
.chart{width:100%;height:auto;color:var(--accent);display:block}
.win-rows{display:grid;gap:8px;margin-top:14px}
.win-rows div{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:10px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.win-rows i{width:22px;height:22px;border-radius:7px;background:var(--accent-2);display:block}
.win-rows span{height:7px;border-radius:99px;background:linear-gradient(90deg,var(--line),color-mix(in srgb,var(--line) 40%,transparent))}
.win-rows b{font-size:.82rem}
.float-card{position:absolute;right:-10px;bottom:-18px;background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow-2);padding:12px 16px;display:grid;gap:2px;animation:floaty 7s ease-in-out .6s infinite}
.float-card b{font:600 1.35rem/1 var(--font-display)}
.float-card span{font-size:.75rem;color:var(--muted)}
.marquee{overflow:hidden;border-block:1px solid var(--line);background:var(--surface-2)}
.marquee-track{display:flex;gap:clamp(28px,4vw,56px);padding:16px 0;width:max-content;animation:marquee 26s linear infinite}
.marquee-track span{font:600 var(--step-1)/1 var(--font-display);color:var(--muted);opacity:.65;white-space:nowrap}
.stats-band{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;align-items:center;padding-block:clamp(48px,6vw,80px)}
.stats-band strong{display:block;font:600 var(--step-3)/1 var(--font-display);letter-spacing:-.02em}
.stats-band span{display:block;color:var(--muted);font-size:.92rem;margin-top:6px;max-width:24ch}
.spark{grid-column:1/-1;width:100%;height:52px;color:var(--accent)}
.grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}
.feat{padding:22px}
.feat .ic{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:11px;background:var(--accent-2);color:var(--accent);margin-bottom:14px}
.feat h3{font-size:1.05rem;margin:0 0 6px}
.highlight{position:relative;border-color:var(--accent);box-shadow:var(--shadow-2)}
.highlight .badge{position:absolute;top:-11px;left:20px;background:var(--accent);color:var(--accent-ink);border-radius:999px;padding:3px 10px;font-size:.72rem;font-weight:600}
.cta-band{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.8fr);gap:clamp(24px,4vw,48px);align-items:center;background:var(--surface);border:1px solid var(--line);border-radius:20px;padding:clamp(24px,4vw,44px);margin-block:clamp(32px,5vw,64px);box-shadow:var(--shadow-1)}
.cta-band h2{margin:6px 0 8px}
details{border-top:1px solid var(--line);padding:14px 0}
details summary{cursor:pointer;font-weight:600;list-style:none;display:flex;justify-content:space-between;gap:12px}
details summary::-webkit-details-marker{display:none}
details summary::after{content:"+";color:var(--muted)}
details[open] summary::after{content:"–"}
details p{margin:10px 0 0;color:var(--muted);max-width:70ch}
.site-foot{border-top:1px solid var(--line);background:var(--surface-2);margin-top:clamp(40px,6vw,80px);padding-block:clamp(32px,4vw,48px) 20px}
.foot-grid{display:grid;grid-template-columns:1.4fr repeat(3,minmax(0,1fr));gap:24px}
.foot-grid b{display:block;margin-bottom:10px;font-size:.9rem}
.foot-grid a{display:block;color:var(--muted);font-size:.9rem;padding:3px 0}
.foot-grid a:hover{color:var(--text)}
.legal{margin-top:24px;padding-top:16px;border-top:1px solid var(--line)}
[data-reveal]{opacity:0;transform:translateY(18px);transition:opacity .6s var(--ease),transform .6s var(--ease)}
[data-reveal].is-visible{opacity:1;transform:none}
@keyframes floaty{50%{transform:translateY(-10px)}}
@keyframes marquee{to{transform:translateX(-50%)}}
@keyframes revealUp{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}
@media (max-width:900px){.hero{grid-template-columns:1fr}.hero-visual{order:-1}.cta-band{grid-template-columns:1fr}.stats-band{grid-template-columns:1fr 1fr}.site-head nav{display:none}.site-head nav.open{display:flex;position:absolute;top:64px;left:0;right:0;flex-direction:column;align-items:flex-start;gap:4px;background:var(--surface);border-bottom:1px solid var(--line);padding:16px clamp(20px,5vw,48px)}.menu-toggle{display:inline-flex}.foot-grid{grid-template-columns:1fr 1fr}.grid.three{grid-template-columns:1fr}}
@media (max-width:560px){.stats-band{grid-template-columns:1fr}.float-card{display:none}}
@media (prefers-reduced-motion:reduce){.window,.float-card,.marquee-track{animation:none}[data-reveal]{opacity:1;transform:none}}
`;


/** Shipped when the screen stage keeps getting truncated: a real, working shell built from the same tokens. */
const FALLBACK_PAGE = `'use client';

import { useMemo, useState } from 'react';

type Item = { id: string; title: string; owner: string; status: 'open' | 'pending' | 'done'; updated: string };

const SEED: Item[] = [
  { id: '1', title: 'Login fails on Safari', owner: 'Maya', status: 'open', updated: '2m ago' },
  { id: '2', title: 'Export drops the last row', owner: 'Ilya', status: 'pending', updated: '1h ago' },
  { id: '3', title: 'Add SSO for enterprise', owner: 'Noah', status: 'open', updated: '3h ago' },
  { id: '4', title: 'Billing page shows old plan', owner: 'Priya', status: 'done', updated: 'Yesterday' },
];

export default function Page() {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | Item['status']>('all');
  const items = useMemo(
    () => SEED.filter((i) => (status === 'all' || i.status === status) && i.title.toLowerCase().includes(query.toLowerCase())),
    [query, status],
  );
  return (
    <main className="wrap">
      <header className="app-head">
        <div>
          <h1>Support queue</h1>
          <p>{items.length} of {SEED.length} tickets</p>
        </div>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tickets" aria-label="Search tickets" />
      </header>
      <nav className="tabs" aria-label="Filter by status">
        {(['all', 'open', 'pending', 'done'] as const).map((k) => (
          <button key={k} className={status === k ? 'tab is-active' : 'tab'} onClick={() => setStatus(k)}>{k}</button>
        ))}
      </nav>
      <ul className="list">
        {items.map((i) => (
          <li key={i.id} className="card">
            <strong>{i.title}</strong>
            <span>{i.owner} - {i.status} - {i.updated}</span>
          </li>
        ))}
        {items.length === 0 && <li className="empty">No tickets match this filter.</li>}
      </ul>
    </main>
  );
}
`;


/** Shipped when the hero stage keeps getting truncated: a complete page written against FALLBACK_CSS. */
function fallbackSiteHtml(site: Site, prompt: string): string {
  const n = site.name, t = site.tagline || headlineFrom(prompt);
  const fonts = /^https?:\/\//.test(site.fonts) ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${site.fonts.replace(/"/g, '')}">` : '';
  const icons = [
    '<path d="M4 19V9m5 10V5m5 14v-7m5 7V8"/>',
    '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    '<path d="M3 7l9-4 9 4-9 4-9-4Zm0 6l9 4 9-4M3 18l9 4 9-4"/>',
    '<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.3l6.1-.7L12 3Z"/>',
    '<path d="M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6l7-3Z"/><path d="M9 12l2 2 4-4"/>',
    '<path d="M4 12a8 8 0 1 1 16 0v5a3 3 0 0 1-3 3h-2"/><path d="M8 13a4 4 0 0 1 8 0"/>',
  ];
  const feats = [
    ['Built for the work', 'Everything your team needs in one place, without the tab juggling.'],
    ['Fits how you already work', 'Start in minutes. No migration project, no consultants, no downtime.'],
    ['Clear when it matters', 'One view of what changed, what it cost and what to do next.'],
    ['Faster every week', 'Small improvements shipped continuously, not once a quarter.'],
    ['Made to be trusted', 'SSO, audit history and data export as standard on every plan.'],
    ['Support that answers', 'Real people, not a queue, from your first day.'],
  ].map(([h, c], i) => `<article class="card feat" data-reveal="up"><span class="ic"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[i]}</svg></span><h3>${h}</h3><p>${c}</p></article>`).join('\n');
  const marquee = ['Northwind', 'Ledgerly', 'Fieldnote', 'Slow Flow', 'Ember & Oak', 'Harbor', 'Kindred', 'Atlas'].map(x => `<span>${x}</span>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${n} - ${t}</title><meta name="description" content="${t}">${fonts}
<link rel="stylesheet" href="styles.css"></head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-head"><div class="wrap"><a href="#" class="wordmark">${n}</a>
  <button class="menu-toggle" data-menu-toggle aria-expanded="false" aria-label="Menu"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
  <nav aria-label="Main"><a href="#features">Features</a><a href="#numbers">Results</a><a href="#pricing">Pricing</a><a href="#faq">FAQ</a><a class="btn primary" href="#start">Get started</a></nav></div></header>
<main id="main">
  <section class="hero wrap" data-reveal="up">
    <div class="hero-copy">
      <p class="kicker">${n}</p>
      <h1>${t}</h1>
      <p class="lede">One place for the work, the numbers and the decisions that follow. Set up in an afternoon, not a quarter.</p>
      <div class="row"><a class="btn primary" href="#start">Start free</a><a class="btn ghost" href="#features">See how it works</a></div>
      <ul class="proof"><li>No card required</li><li>Set up in 5 minutes</li><li>Cancel anytime</li></ul>
    </div>
    <div class="hero-visual" aria-hidden="true">
      <div class="window">
        <div class="win-bar"><span class="dots"><i></i><i></i><i></i></span><b>${n}</b><span class="win-pill">Live</span></div>
        <div class="win-body">
          <svg class="chart" viewBox="0 0 320 150" role="img" aria-label="Growth chart">
            <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
            <path d="M0 120 L40 104 L80 110 L120 82 L160 88 L200 58 L240 64 L280 30 L320 22 L320 150 L0 150 Z" fill="url(#fill)"/>
            <path d="M0 120 L40 104 L80 110 L120 82 L160 88 L200 58 L240 64 L280 30 L320 22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
            <circle cx="280" cy="30" r="4.5" fill="currentColor"/>
          </svg>
          <div class="win-rows"><div><i></i><span></span><b>2.4x</b></div><div><i></i><span></span><b>18k</b></div><div><i></i><span></span><b>94%</b></div></div>
        </div>
      </div>
      <div class="float-card"><b>+38%</b><span>this week</span></div>
    </div>
  </section>
  <div class="marquee" aria-hidden="true"><div class="marquee-track">${marquee}${marquee}</div></div>
  <section id="features" class="wrap" data-reveal="up"><p class="kicker">Features</p><h2>Why teams switch</h2><div class="grid">${feats}</div></section>
  <section id="numbers" class="wrap stats-band" data-reveal="up">
    <div><strong data-count="4.2">0</strong><span>hours saved per person each week</span></div>
    <div><strong data-count="94" data-suffix="%">0</strong><span>of work completed on the first pass</span></div>
    <div><strong data-count="18" data-suffix="k">0</strong><span>teams running on ${n}</span></div>
    <svg class="spark" viewBox="0 0 160 48" aria-hidden="true"><path d="M0 40 L20 32 L40 34 L60 22 L80 26 L100 14 L120 18 L140 8 L160 4" fill="none" stroke="currentColor" stroke-width="2"/></svg>
  </section>
  <section id="pricing" class="wrap" data-reveal="up"><p class="kicker">Pricing</p><h2>Simple plans, no surprises</h2>
    <div class="grid three">
      <article class="card"><h3>Starter</h3><p class="price">$0</p><p>For trying it out on one project.</p><a class="btn ghost" href="#start">Start free</a></article>
      <article class="card highlight"><span class="badge">Most popular</span><h3>Team</h3><p class="price">$29</p><p>Per person, per month. Everything in Starter.</p><a class="btn primary" href="#start">Choose Team</a></article>
      <article class="card"><h3>Scale</h3><p class="price">$79</p><p>SSO, audit history and a named contact.</p><a class="btn ghost" href="#start">Talk to us</a></article>
    </div></section>
  <section id="start" class="wrap cta-band" data-reveal="up"><div><p class="kicker">Start today</p><h2>Bring your first project</h2><p>Tell us what you are working on and we will set up your workspace the same day.</p></div>
    <form class="form" novalidate><label>Work email<input type="email" name="email" placeholder="you@company.com" required></label><button class="btn primary" type="submit">Request access</button><p class="small muted form-note" aria-live="polite"></p></form></section>
  <section id="faq" class="wrap" data-reveal="up"><p class="kicker">FAQ</p><h2>Questions</h2>
    <details><summary>Can I import my data?</summary><p>Yes - CSV, and a one-click importer for the tools you left behind.</p></details>
    <details><summary>Is there a free plan?</summary><p>Yes, and it does not expire. Upgrade only when the team asks.</p></details>
    <details><summary>Who owns the data?</summary><p>You do. Export everything at any time.</p></details>
    <details><summary>How is billing handled?</summary><p>Monthly or annual, per person, cancel from the admin settings.</p></details></section>
</main>
<footer class="site-foot"><div class="wrap foot-grid">
  <div><b>${n}</b><p class="small muted">${t}</p></div>
  <div><b>Product</b><a href="#features">Features</a><a href="#pricing">Pricing</a><a href="#faq">FAQ</a></div>
  <div><b>Company</b><a href="#start">Contact</a><a href="#numbers">Results</a></div>
  <div><b>Legal</b><a href="#">Privacy</a><a href="#">Terms</a></div>
</div><div class="wrap small muted legal">(c) ${new Date().getFullYear()} ${n}. All rights reserved.</div></footer>
<script src="main.js" defer></script>
</body></html>`;
}

const BUDGET = '\nRESPONSE BUDGET: the entire JSON must stay under 15,000 characters. If you are running long, shorten the content - never let the JSON get cut off mid-string.';
const JSON_SHAPE = (paths: string) => `Return ONLY JSON: {"site":{"name":"...","tagline":"...","description":"..."},"files":[${paths}]}. No markdown, no commentary.`;

const fileSpec = (paths: string[]) => paths.map(p => `{"path":"${p}","content":"..."}`).join(',');

const SAFE_PATH = /^(?!\/)(?!.*\.\.)[a-zA-Z0-9_\-./]{1,120}$/;
const OK_EXT = /\.(html|css|js|mjs|cjs|jsx|ts|tsx|json|svg|txt|md|webmanifest)$/i;

/** Clean one stage's output: per-file validation without requiring the project's entry file to be present yet. */
function filesFrom(input: unknown): AppFile[] {
  if (!Array.isArray(input)) throw new AiError('The AI returned no files. Try again.');
  const out: AppFile[] = []; const seen = new Set<string>();
  for (const raw of input.slice(0, 12)) {
    const path = String((raw as AppFile)?.path ?? '').replace(/^\.?\//, '').trim();
    const content = String((raw as AppFile)?.content ?? '');
    if (!SAFE_PATH.test(path) || !OK_EXT.test(path) || !content.trim()) continue;
    if (seen.has(path)) continue; seen.add(path); out.push({ path, content });
  }
  if (!out.length) throw new AiError('The AI returned an empty file set. Try again.');
  return out;
}

/** A plausible brand name and headline from a brief, so a fallback page never prints the raw prompt. */
const FILLER = /^(a|an|the|simple|landing|page|site|website|web|app|mobile|saas|tool|platform|product|service|dashboard|interface|for|that|which|with|into|from|of|in|and|or|to|your|their|our|it|its|is|are|be|can|will|so|very|really|easy|easily|beautiful|modern|clean|minimal|premium|professional|store|button|buttons|hero|grid|home|screen|screens|view|section|selected|opening|spring|summer|winter|fall|autumn|soon|today)$/i;
const TYPEHEAD = /^((simple|modern|minimal|premium|beautiful|clean|single[- ]page|one[- ]page|multi[- ]page)\s+)*((saas|marketing|product|business|portfolio|waitlist|startup|company)\s+)?((landing|home)\s+page|website|web app|site|app)\s+/i;
const VERBS = /^(turns|helps|tracks|manages|builds|makes|sells|plans|finds|organi[sz]es|automates|keeps|gives|brings|connects|shows|teaches|reminds)\b/i;
function brandFrom(prompt: string) {
  const quoted = prompt.match(/["“]([A-Za-z0-9][^"”]{1,30})["”]/);
  const named = prompt.match(/\b(?:called|named)\s+([A-Z][A-Za-z0-9&.\-]{1,24})/);
  const direct = (quoted?.[1] ?? named?.[1] ?? '').trim();
  if (direct) return direct;
  const words = prompt.replace(/["“][^"”]{1,40}["”]/g, ' ').replace(/[^A-Za-z0-9\s-]/g, ' ').split(/\s+/)
    .filter(w => w.length > 2 && !FILLER.test(w) && !VERBS.test(w)).slice(-2);
  const name = words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  return (name || 'Northwind').slice(0, 30);
}
function headlineFrom(prompt: string) {
  let frag = prompt.replace(/["“][^"”]{1,40}["”]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(build|create|make|design|a|an|the)\s+/i, '').replace(TYPEHEAD, '').replace(/^for\s+/i, '')
    .replace(/^(a|an|the)\s+/i, '').replace(/^[\s,;.:-]+/, '')
    .replace(/^(saas|software|service|solution|platform|tool|product|app|website|site|company|business|team)\s+(that|which|to)\s+/i, '')
    .split(':')[0].trim().replace(/[,;][\s\S]*$/, '').replace(/\s+(with|and|including|plus)\b[\s\S]*$/i, '')
    .replace(/[.;][\s\S]*$/, '').replace(/[,\s]+$/, '').trim();
  // A brief usually states the benefit with a third-person verb ("turns calls into notes"); a headline reads better in the imperative.
  frag = frag.replace(VERBS, w => w.replace(/s$/i, ''));
  const h = frag.charAt(0).toUpperCase() + frag.slice(1);
  return h.length >= 16 && h.split(' ').length >= 3 ? h.slice(0, 88) : 'Work that moves itself forward';
}
function siteFrom(raw: unknown, fallback: string): Site {
  const s = (raw ?? {}) as Partial<Site>;
  const name = String(s.name || '').trim().slice(0, 60) || brandFrom(fallback);
  const tagline = String(s.tagline || '').trim().slice(0, 140) || headlineFrom(fallback);
  return {
    name,
    tagline,
    description: String(s.description || '').trim().slice(0, 200) || `${name} - ${tagline}`,
    fonts: String(s.fonts || '').trim().slice(0, 200),
  };
}

/** One JSON stage, retried once. A truncated answer is retried SHORTER, not identically - the provider cut it off. */
type StageOpts = {
  label: string; system: string; user: string; maxTokens: number; model?: string;
  /** Flags a stage that parsed fine but produced something too thin to ship, so it gets one better attempt. */
  check?: (files: AppFile[], site?: Partial<Site>) => string | null;
  /** A single-file stage whose model sometimes answers with raw source instead of JSON; accept that as the file. */
  rawPath?: string;
  /** Extra gate for a raw answer (e.g. it must be a whole document, not a fragment). */
  rawCheck?: (content: string) => string | null;
  /** Set false for stages that answer in plain source (CSS) instead of JSON. */
  json?: boolean;
  ctx?: BuildCtx;
};
async function stage(opts: StageOpts): Promise<{ site?: Partial<Site>; files: AppFile[] }> {
  const ctx = opts.ctx ?? {};
  const emit = (status: StageEvent['status'], extra: Partial<StageEvent> = {}) =>
    ctx.onStage?.({ stage: opts.label, status, detail: stageLabel(opts.label), ...extra });
  let last: unknown; let prevFinish = ''; let prevLen = 0; let complaint = '';
  emit('start');
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) emit('retry', { detail: `${stageLabel(opts.label)} — retrying smaller` });
    const note = attempt
      ? `\n\nIMPORTANT: your previous answer was ${complaint ? `rejected because ${complaint}` : prevFinish === 'length' ? 'cut off by the length limit' : 'malformed'}. Return a COMPLETE but SMALLER result now: ${opts.rawPath ? 'fewer sections, shorter copy, and stop well inside the character budget so the closing tags/braces are included' : 'fewer files, shorter content, and make sure the JSON closes properly'}.`
      : '';
    const { content, finish, model: answered } = await chat({ system: opts.system + BUDGET + note, user: opts.user, maxTokens: opts.maxTokens, temperature: attempt ? 0.15 : 0.4, json: opts.json ?? true, model: opts.model, signal: ctx.signal }).catch(e => { emit('failed', { detail: `${stageLabel(opts.label)} failed` }); throw e; });
    ctx.model = answered;
    prevFinish = finish; prevLen = content.length; complaint = '';
    try {
      const parsed = parseJson<{ site?: Partial<Site>; files: AppFile[] }>(content);
      const files = parsed.files ? filesFrom(parsed.files) : [];
      if (!files.length && !parsed.site) throw new Error('The AI returned no files.');
      const issue = opts.check?.(files, parsed.site) ?? null;
      if (issue) { complaint = issue; last = new Error(issue); continue; }
      emit('done', { files: files.map(f => f.path), model: ctx.model });
      return { site: parsed.site, files };
    } catch (e) {
      // Some single-file stages (preview, screens) answer in raw source instead of the JSON envelope. Take it.
      if (opts.rawPath && (opts.rawCheck || /^\s*</.test(content))) {
        const raw = content.replace(/^```[a-z]*\n?/i, '').replace(/```\s*$/, '').trim();
        try {
          const files = [{ path: opts.rawPath, content: raw }];
          const issue = (opts.rawCheck?.(raw) ?? null) || (opts.check?.(files, undefined) ?? null);
          if (!issue) { emit('done', { files: files.map(f => f.path), model: ctx.model }); return { files }; }
          complaint = issue; last = new Error(issue); continue;
        } catch { /* fall through to the normal error */ }
      }
      last = e as Error;
    }
  }
  const msg = last instanceof Error ? last.message : String(last);
  emit('failed', { detail: `${stageLabel(opts.label)} incomplete — using fallback where possible` });
  throw new AiError(`The ${opts.label} step came back incomplete (${msg}; ${prevLen} chars, finish=${prevFinish || 'unknown'}). Try again.`);
}

/* ---------------------------------------------------------------- site ---------------------------------------------------------------- */

async function buildSite(prompt: string, model?: string, single = false, ctx: BuildCtx = {}): Promise<BuildResult> {
  const steps: string[] = ['design'];
  const notes: string[] = [];
  // Stage 0: a tiny brand brief (name, tagline, fonts). Keeping this separate from the stylesheet lets the CSS
  // stage answer in plain CSS - JSON-escaping a long stylesheet is what used to push it past the provider's cap.
  const brief = await stage({
    ctx,
    model, maxTokens: 1200, label: 'brief',
    system: `You are a brand strategist. Reply with ONLY JSON: {"site":{"name":"...","tagline":"...","description":"...","fonts":"https://fonts.googleapis.com/css2?family=...&display=swap"}}. name is a believable brand name for this brief (never the raw prompt). tagline is one specific sentence under 90 characters. description is one sentence under 160. fonts is a real Google Fonts URL for a considered pairing that fits the brand.`,
    user: `Brand/site brief: ${prompt}`,
  }).catch((e: Error) => { notes.push('brief: ' + e.message.slice(0, 220)); return { files: [] as AppFile[], site: undefined }; });
  const site = siteFrom(brief.site, prompt);

  // Stage 1: the stylesheet IS the design. Generating raw CSS keeps every character of the budget for CSS.
  const RAW_CSS = (raw: string) => (/[{}]/.test(raw) && !/<\s*(?:html|body|head|div|section)/i.test(raw) ? null : 'the answer was not a plain CSS stylesheet');
  const css = await stage({
    ctx,
    model, maxTokens: 7000, label: 'design', rawPath: 'styles.css', rawCheck: RAW_CSS, json: false,
    system: `You are a senior product designer writing the production stylesheet for a marketing website, for the brand "${site.name}" (${site.tagline}). Write PLAIN CSS only - no HTML, no markdown fences, no explanation.\n${STANDARD}\nWrite the CORE stylesheet ONLY - reset, :root tokens, fluid type scale, layout shell, nav, hero, section headers, buttons, cards base, footer. 55-75 lines and under 5000 characters. It MUST be complete (close the last rule, never truncate) - a second pass adds feature cards, pricing, FAQ, forms and utilities.`,
    user: `Brand/site brief: ${prompt}`,
    check: f => {
      const css = f.find(x => x.path === 'styles.css')?.content ?? '';
      if (css.length < 2400) return `the stylesheet was only ${css.length} characters; it needs the core design system (reset, tokens, type scale, nav, hero, buttons, footer)`;
      if (!/--[a-z0-9-]+\s*:/.test(css)) return 'the stylesheet had no CSS custom property tokens';
      if ((css.match(/@keyframes/g) ?? []).length < 1) return 'the stylesheet shipped no keyframe animations';
      if (!/gradient\(/.test(css)) return 'the stylesheet had no gradients for depth';
      return null;
    },
  }).catch((e: Error) => { notes.push('design: ' + e.message.slice(0, 220)); return { files: [] as AppFile[], site: undefined }; });
  let files = css.files.length ? css.files : [{ path: 'styles.css', content: FALLBACK_CSS }];
  // The first pass sometimes returns a fragment (3-4KB). Rather than ship that or the generic fallback, ask for the
  // remaining components in a second, narrower pass and append it.
  const firstCss = files.find(f => f.path === 'styles.css')?.content ?? '';
  if (firstCss.length < 16000) {
    const extra = await stage({
    ctx,
      label: 'design2', model, maxTokens: 8000, rawPath: 'styles.css', rawCheck: RAW_CSS, json: false,
      system: `You are a senior product designer completing a marketing stylesheet. Reply with PLAIN CSS only - additional rules for the components below, no reset, no html/body rules, no @import, 70-90 lines and under 6500 characters, complete and under budget. Use the same token and class names as the existing file where they exist.\n${STANDARD}`,
      user: `Brand/site brief: ${prompt}\n\nEXISTING stylesheet (extend it, do not repeat it):\n${firstCss.slice(0, 6000)}\n\nWrite only the CSS this site still needs: feature grid cards, pricing table, testimonial, FAQ, contact/CTA form, footer columns, utilities and three breakpoints. Skip anything already defined.`,
      check: f => ((f.find(x => x.path === 'styles.css')?.content?.length ?? 0) < 1500 ? 'the stylesheet additions were too short' : null),
    }).catch((e: Error) => { notes.push('design2: ' + e.message.slice(0, 220)); return null; });
    const add = extra?.files.find(f => f.path === 'styles.css')?.content ?? '';
    if (add.trim()) files = [{ path: 'styles.css', content: firstCss + '\n\n/* ---- components ---- */\n' + add }];
  }

  // Stage 2: index.html consumes those classes; it must not invent new ones. The page is generated in two
  // halves (top: head/header/hero, bottom: sections/footer) because a single full-page answer gets truncated.
  steps.push('hero');
  const top = await stage({
    ctx,
    model, maxTokens: 7000, label: 'hero', rawPath: 'index.html',
    rawCheck: raw => (/^\s*<!doctype|^\s*<html/i.test(raw) && /<\/(section|header)>/i.test(raw) && raw.length > 1200 ? null : 'the answer was an HTML fragment, not a page opening'),
    system: `You are a senior front-end engineer building the TOP of a page against an EXISTING stylesheet. Use its class names.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['index.html']))}\nReturn the page opening ONLY: <!doctype html>, <html>, <head> with <meta name="viewport">, a Google Fonts <link>, <title>, meta description and <link rel="stylesheet" href="styles.css">, then <body> with the header/nav and the hero section (headline, subhead, two CTAs, one inline SVG illustration or mockup). Do NOT close </body></html> and do NOT write the rest of the page - the second half is generated separately. Under 3400 characters${single ? '; navigation anchors to sections on this page (never other .html files)' : ''}.`,
    user: `Site: ${site.name} - ${site.tagline}\nBrief: ${prompt}\n\nSTYLESHEET (use these class names verbatim):\n${files[0].content.slice(0, 12000)}`,
  }).catch((e: Error) => { notes.push('hero: ' + e.message.slice(0, 220)); return { files: [] as AppFile[], site: undefined }; });
  const topHtml = top.files.find(f => f.path === 'index.html')?.content ?? '';
  const bottom: { files: AppFile[] } | null = topHtml ? await stage({
    ctx,
    model, maxTokens: 7000, label: 'hero2', rawPath: 'index.html',
    rawCheck: raw => (/^\s*<(section|main|div)/i.test(raw) && /<\/footer>|<\/section>/i.test(raw) && raw.length > 900 ? null : 'the answer was not a section fragment'),
    system: `You are a senior front-end engineer building the REST of a page against an EXISTING stylesheet. Use its class names. Reply with PLAIN HTML only - no <html>, <head>, <body> or explanation.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['index.html']))}\nReturn ONLY the sections after the hero, in order: three feature/proof cards, a stats or testimonial band, a pricing or offer block, a FAQ or CTA band, and the footer with columns and a small form. Use data-reveal on section headers and at least two inline SVG icons. Start at the first <section> and end with </footer>. Under 3400 characters, complete.`,
    user: `Site: ${site.name} - ${site.tagline}\nBrief: ${prompt}\n\nTHE PAGE OPENING ALREADY WRITTEN (continue this page, do not repeat the hero):\n${topHtml.slice(0, 2600)}\n\nSTYLESHEET (class names):\n${files[0].content.slice(0, 9000)}`,
  }).catch((e: Error) => { notes.push('hero2: ' + e.message.slice(0, 220)); return null; }) : null;
  const bottomHtml = bottom?.files.find((f: AppFile) => f.path === 'index.html')?.content ?? '';
  if (topHtml) {
    const page = topHtml.replace(/\s*$/, '') + '\n' + (bottomHtml || '') + (/<\/html>/i.test(bottomHtml) ? '' : '\n</body>\n</html>');
    files = merge(files, [{ path: 'index.html', content: page }]);
  } else {
    files = merge(files, [{ path: 'index.html', content: fallbackSiteHtml(site, prompt) }]);
  }

  // Stage 3: the remaining pages, sharing the real header/footer extracted from index.html. A landing page is
  // deliberately one page, so this stage is skipped and the nav links to other pages are stripped later.
  if (!single) {
  steps.push('pages');
  const index = files.find(f => f.path === 'index.html')?.content ?? '';
  const header = (index.match(/<header[\s\S]*?<\/header>/i)?.[0] ?? '').slice(0, 2600);
  const footer = (index.match(/<footer[\s\S]*?<\/footer>/i)?.[0] ?? '').slice(0, 2600);
  const extra = await stage({
    ctx,
    model, maxTokens: 14000, label: 'pages',
    system: `You are a senior front-end engineer adding pages to an EXISTING static site. Reuse the stylesheet classes and the exact header/footer markup given to you; only the <main> content changes. Every page: full <!doctype html>, SEO <title> and meta description, relative links to styles.css and main.js.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['features.html', 'pricing.html']))}`,
    user: `Site: ${site.name} - ${site.tagline}\nBrief: ${prompt}\nReturn exactly 2 pages that fit this brief, each UNDER 65 lines and UNDER 4200 characters (e.g. features.html, pricing.html).\n\nHEADER (copy verbatim, set aria-current on the active link):\n${header}\n\nFOOTER (copy verbatim):\n${footer}\n\nSTYLESHEET CLASSES:\n${files[0].content.slice(0, 9000)}`,
  }).catch((e: Error) => { notes.push('pages: ' + e.message.slice(0, 220)); return { files: [] as AppFile[] }; }); // Extra pages are a bonus: never lose the build over them
  files = merge(files, extra.files);
  }

  // Stage 4: polish. It returns only the rules that are missing; we append them ourselves, so a long stylesheet
  // can never be truncated and the existing design can never be accidentally deleted.
  steps.push('polish');
  const issues = audit(kindOf(files), files);
  const cssSoFar = files.find(f => f.path === 'styles.css')?.content ?? '';
  const polished = await stage({
    ctx,
    model, maxTokens: 5000, label: 'polish',
    system: `You are a senior design engineer polishing a finished stylesheet. Return ONLY ADDITIONAL CSS rules to append - no @import, no reset, no rules that already exist, at most 30 lines, under 2800 characters.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['styles.css']))}`,
    user: `Site: ${site.name}\nBrief: ${prompt}\nMissing or weak: ${issues.length ? issues.join('; ') : 'hover/focus polish, depth, responsive gaps'}\n\nEXISTING styles.css (do not repeat any of it):\n${cssSoFar.slice(0, 12000)}`,
  }).catch((e: Error) => { notes.push('polish: ' + e.message.slice(0, 220)); return null; });
  const additions = polished?.files.find(f => f.path === 'styles.css')?.content ?? '';
  if (additions.trim()) files = merge(files, [{ path: 'styles.css', content: cssSoFar + '\n\n/* ---- polish ---- */\n' + additions }]);

  return { files: finalise(files, site.fonts), site, steps, notes };
}

/* ----------------------------------------------------------------- web ----------------------------------------------------------------- */

const pkg = (name: string) => JSON.stringify({
  name: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'app',
  version: '0.1.0', private: true,
  scripts: { dev: 'next dev', build: 'next build', start: 'next start' },
  dependencies: { next: '15.1.0', react: '19.0.0', 'react-dom': '19.0.0' },
  devDependencies: { typescript: '^5', '@types/node': '^22', '@types/react': '^19', '@types/react-dom': '^19' },
}, null, 2);

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: 'ES2022', lib: ['dom', 'dom.iterable', 'esnext'], allowJs: true, skipLibCheck: true, strict: true,
    noEmit: true, esModuleInterop: true, module: 'esnext', moduleResolution: 'bundler', resolveJsonModule: true,
    isolatedModules: true, jsx: 'preserve', incremental: true, plugins: [{ name: 'next' }], paths: { '@/*': ['./*'] },
  },
  include: ['next-env.d.ts', '**/*.ts', '**/*.tsx', '.next/types/**/*.ts'], exclude: ['node_modules'],
}, null, 2);

const layout = (site: Site) => `import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: ${JSON.stringify(site.name)},
  description: ${JSON.stringify(site.description)},
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;

async function buildWeb(prompt: string, model?: string, ctx: BuildCtx = {}): Promise<BuildResult> {
  const steps: string[] = ['design'];
  const css = await stage({
    ctx,
    model, maxTokens: 9000, label: 'design',
    system: `You are a senior product designer writing app/globals.css for a Next.js 15 App Router product.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['app/globals.css']))}\nThis is an APPLICATION, not a marketing site: include app shell, sidebar or topbar, cards, tables, badges, buttons, inputs, empty states, toasts, modal. Dark surfaces allowed; keep tokens identical in name. 180-260 lines and COMPLETE.`,
    user: `App brief: ${prompt}`,
    check: f => {
      const css = f.find(x => x.path === 'app/globals.css')?.content ?? '';
      if (css.length < 5000) return `the stylesheet was only ${css.length} characters; the app needs its full design system (tokens, shell, cards, tables, forms, states, breakpoints)`;
      if (!/--/.test(css)) return 'the stylesheet had no design tokens';
      return null;
    },
  }).catch((e: Error) => { notes.push('design: ' + e.message.slice(0, 220)); return { files: [] as AppFile[], site: undefined }; });
  const site = siteFrom(css.site, prompt);
  const appCss = css.files.find(f => f.path === 'app/globals.css')?.content ?? FALLBACK_CSS;
  const files: AppFile[] = [
    ...(css.files.length ? css.files : [{ path: 'app/globals.css', content: appCss }]),
    { path: 'package.json', content: pkg(site.name) },
    { path: 'tsconfig.json', content: TSCONFIG },
    { path: 'next.config.mjs', content: `/** @type {import('next').NextConfig} */\nconst nextConfig = { reactStrictMode: true };\nexport default nextConfig;\n` },
    { path: 'app/layout.tsx', content: layout(site) },
  ];

  // The preview is what the user actually looks at, so it is generated before the source files: a truncation in
  // app/page.tsx can then fall back to a real shell without losing the deliverable.
  steps.push('preview');
  const notes: string[] = [];
  const preview = await stage({
    ctx,
    label: 'preview', model, maxTokens: 6000, rawPath: 'preview.html',
    system: `You are a senior front-end engineer producing preview.html: the main screen of an app, as a plain HTML document. The project's stylesheet is inlined into it automatically for you - do NOT paste the stylesheet, do NOT add a <link>. Use the SAME class names it defines, add a small <style> block (under 40 lines) for anything the stylesheet lacks, and a <script> at the end for working interactions with seeded data. All JavaScript must live in that ONE <script>, attach listeners with addEventListener, and every function it calls must be defined in the same script - never call a handler you did not define. Required: a header with the product name and nav, a page heading that states what this screen is for, at least 8 real content items (cards, rows or list entries with realistic values), two controls that visibly do something (filter/tab/segment, search, add, toggle, modal) and an empty state. 80-110 lines and under 4200 characters, COMPLETE.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['preview.html']))}`,
    user: `App: ${site.name} - ${site.tagline}\nBrief: ${prompt}\n\nThe app's stylesheet:\n${appCss.slice(0, 7000)}`,
    check: f => {
      const html = f.find(x => x.path === 'preview.html')?.content ?? '';
      if (html.length < 700) return `preview.html was only ${html.length} characters; it needs the full screen markup`;
      if ((html.match(/<button|<li|<input|<section|<div/gi) ?? []).length < 8) return 'preview.html had too little markup for a real screen';
      return null;
    },
  }).catch(() => null);
  let all: AppFile[] = files;
  if (preview) {
    all = merge(all, preview.files.filter(f => f.path === 'preview.html'));
  } else {
    // The full-screen ask can truncate. Try once more for markup only, then fall back to the generic shell.
    const compact = await stage({
    ctx,
      label: 'preview2', model, maxTokens: 5000, rawPath: 'preview.html',
      system: `Return ONLY the inner HTML of an app screen - no <html>, <head>, <style>, <link> or stylesheet. A semantic fragment: header with nav, h1, toolbar with two working controls, a list or grid of at least 8 items with realistic values, and a small <script> (max 30 lines) at the end that filters, toggles, adds or opens a modal. All JavaScript must be in that one script and every function it calls must be defined there - never reference an undefined handler. Use the stylesheet's class names: card, btn, btn primary, badge, grid, row, muted, small, kicker. 55-90 lines, under 3400 characters, COMPLETE.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['preview.html']))}`,
      user: `App: ${site.name} - ${site.tagline}\nBrief: ${prompt}\n\nThe app's stylesheet:\n${appCss.slice(0, 5000)}`,
      check: f => ((f.find(x => x.path === 'preview.html')?.content.length ?? 0) < 600 ? 'the markup was too short' : null),
    }).catch((e: Error) => { notes.push('preview2: ' + e.message.slice(0, 180)); return null; });
    const ok = compact?.files.find(f => f.path === 'preview.html')?.content ?? '';
    if (ok.trim()) all = merge(all, [{ path: 'preview.html', content: `<body>${ok}</body>` }]);
  }

  steps.push('screens');
  const page = await stage({
    ctx,
    label: 'screens', model, maxTokens: 6000,
    system: `You are a senior front-end engineer building the main screen of a Next.js 15 App Router product against an EXISTING globals.css. Use the stylesheet's class names; add no new CSS files.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['app/page.tsx']))}\nRules: TypeScript, 'use client' where state is used, real working interactions (search, filters, tabs, forms), realistic seeded data, loading and empty states. ONE file, 55-80 lines, under 3400 characters, complete. Define every function you call.`,
    user: `App: ${site.name} - ${site.tagline}\nBrief: ${prompt}\n\nSTYLESHEET (use these class names verbatim):\n${appCss.slice(0, 8000)}`,
    rawPath: 'app/page.tsx',
    check: f => {
      const page = f.find(x => x.path === 'app/page.tsx')?.content ?? '';
      if (page.length < 800 || !/export default/.test(page)) return 'app/page.tsx was a stub; it needs the real screen component';
      return null;
    },
  }).catch((e: Error) => { notes.push('screens: ' + e.message.slice(0, 180)); return null; });
  const pageFile = page?.files.find(f => f.path === 'app/page.tsx' && f.content.trim().length > 600) ?? { path: 'app/page.tsx', content: FALLBACK_PAGE };
  all = merge(all, [pageFile]);

  steps.push('components');
  const parts = await stage({
    ctx,
    label: 'components', model, maxTokens: 5000,
    system: `You are a senior front-end engineer adding the components the main screen imports. TypeScript, client components where needed, no new CSS files, typed props. Each file 35-70 lines, under 3200 characters, complete.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['components/Row.tsx']))}`,
    user: `App: ${site.name} - ${site.tagline}\nBrief: ${prompt}\n\nThe main screen (return 1-2 components it imports, matching import paths exactly):\n${pageFile.content.slice(0, 4000)}`,
  }).catch(() => null);
  if (parts) all = merge(all, parts.files.filter(f => /^components\//.test(f.path) && /\.(tsx|ts)$/.test(f.path)));

  // Guarantee the preview: inline the generated stylesheet into whatever markup the model produced (so it is
  // styled by the same design system), or fall back to a compact shell if it produced nothing usable.
  const globals = all.find(f => f.path === 'app/globals.css')?.content ?? FALLBACK_CSS;
  const previewFile = all.find(f => f.path === 'preview.html');
  const previewOk = !!previewFile && previewFile.content.trim().length > 400;
  if (!previewOk) notes.push('preview: replaced with the built-in shell');
  const previewHtml = previewOk ? (previewFile as AppFile).content : FALLBACK_PREVIEW;
  all = merge(all.filter(f => f.path !== 'preview.html'), [{ path: 'preview.html', content: withStylesheet(previewHtml, globals) }]);

  steps.push('data');
  const api = await stage({
    ctx,
    model, maxTokens: 8000, label: 'data',
    system: `You are a senior Next.js engineer adding the server side of the app. Plain TypeScript, no database packages: persist to a JSON file in .data/ with an in-memory cache and typed helpers in lib/store.ts.\n${JSON_SHAPE(fileSpec(['lib/store.ts', 'app/api/items/route.ts']))}\nRules: one Route Handler per noun with GET/POST (and PUT/DELETE where the UI needs them), zod-free manual validation, proper status codes, no secrets. The client UI already calls these; keep the shapes simple.`,
    user: `App: ${site.name}\nBrief: ${prompt}\nExisting client files: ${all.filter(f => /\.(tsx|ts)$/.test(f.path)).map(f => f.path).join(', ')}\n\nReturn the store plus at least one API route that the screen can actually use.`,
  }).catch(() => null);
  if (api) all = merge(all, api.files.filter(f => /^(lib|app\/api)\//.test(f.path)));

  if (!all.some(f => f.path === 'app/page.tsx')) notes.push('screens: fell back to the built-in page');
  return { files: finalise(all), site, steps, notes };
}

/* ---------------------------------------------------------------- mobile --------------------------------------------------------------- */

async function buildMobile(prompt: string, model?: string, ctx: BuildCtx = {}): Promise<BuildResult> {
  const r = await stage({
    ctx,
    model, maxTokens: 12000, label: 'build',
    system: `You are a senior React Native engineer and mobile designer. Produce an Expo (SDK 52) app.\n${STANDARD}\n${JSON_SHAPE(fileSpec(['package.json', 'app.json', 'App.js']))}\nRules: App.js holds the WHOLE UI with a default export and imports ONLY from "react", "react-native" and "expo-status-bar" (it is previewed through react-native-web). package.json: expo, react, react-native, expo-status-bar, "main": "node_modules/expo/AppEntry.js". Use StyleSheet.create, SafeAreaView, ScrollView/FlatList, Pressable, TextInput; design for 390x844 with a bottom tab bar and touch targets >= 44px. Realistic seeded data, working local state.`,
    user: prompt,
  });
  return { files: finalise(r.files), site: siteFrom(r.site, prompt), steps: ['build'] };
}

/* ---------------------------------------------------------------- shared --------------------------------------------------------------- */

function merge(base: AppFile[], add: AppFile[]): AppFile[] {
  const map = new Map(base.map(f => [f.path, f]));
  for (const f of add) {
    if (/\.html$/i.test(f.path) && f.content.trim().length < 1200) continue; // stub page, not worth shipping
    map.set(f.path, f);
  }
  return [...map.values()];
}

function kindOf(files: AppFile[]): Kind {
  if (files.some(f => f.path === 'package.json' && /react-native|expo/.test(f.content))) return 'mobile';
  if (files.some(f => f.path === 'app/page.tsx')) return 'web';
  return 'site';
}

const PLACEHOLDER = /lorem ipsum|your company|your-company|brand name|placeholder\.(com|org|net)|example\.com|(^|\s)TODO(\s|:)|\[(?:product|company|brand|insert)[^\]]*\]/i;

/** Cheap deterministic audit. Findings are fed to the polish stage instead of blocking the build. */
export function audit(kind: Kind, files: AppFile[]): string[] {
  const issues: string[] = [];
  const by = (p: RegExp) => files.filter(f => p.test(f.path)).map(f => f.content).join('\n');
  const css = by(/\.css$/), html = by(/\.html$/);
  if (kind !== 'mobile') {
    const media = (css.match(/@media/g) ?? []).length;
    if (media < 2) issues.push(`only ${media} media query - add responsive breakpoints`);
    if (!/:focus-visible/.test(css)) issues.push('no :focus-visible styles');
    if (!/:hover/.test(css)) issues.push('no hover states');
    if (!/--[a-z0-9-]+\s*:/.test(css)) issues.push('no CSS custom property tokens');
    if (!/clamp\(/.test(css)) issues.push('no fluid clamp() type scale');
  }
  if (html) {
    if (!/<meta[^>]+name=["']description["']/i.test(html)) issues.push('missing meta description');
    if ((html.match(/<h1[\s>]/gi) ?? []).length > 2) issues.push('too many h1 elements');
    const imgs = html.match(/<img\b[^>]*>/gi) ?? [];
    const noAlt = imgs.filter(t => !/\balt\s*=/.test(t)).length;
    if (noAlt) issues.push(`${noAlt} image(s) without alt text`);
  }
  const placeholderIn = files.filter(f => /\.(html|tsx|jsx|css|js)$/.test(f.path) && PLACEHOLDER.test(f.content.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '')));
  if (placeholderIn.length) issues.push(`placeholder copy in ${placeholderIn.map(f => f.path).join(', ')}`);
  return issues.slice(0, 6);
}

/** The model forgets the local <link>/<script> wiring surprisingly often; unstyled output is unacceptable, so
 *  guarantee it deterministically instead of hoping the prompt is obeyed. */
function wire(files: AppFile[], fonts = ''): AppFile[] {
  const hasCss = files.some(f => f.path === 'styles.css');
  const hasJs = files.some(f => f.path === 'main.js');
  if (hasCss && !hasJs) {
    // Every page may reference main.js; ship a conservative script that only enhances what it finds.
    files = [...files, { path: 'main.js', content: MAIN_JS }];
  }
  const js = files.some(f => f.path === 'main.js');
  return files.map(f => {
    if (!/\.html$/i.test(f.path) || f.path === 'preview.html') return f;
    let html = f.content;
    const addToHead = (tag: string) => {
      if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, m => m + '\n  ' + tag);
      if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, '  ' + tag + '\n</head>');
      return /<html[^>]*>/i.test(html) ? html.replace(/<html[^>]*>/i, m => m + '\n<head>' + tag + '</head>') : tag + html;
    };
    if (hasCss && !/href=["'][^"']*styles\.css["']/i.test(html)) html = addToHead('<link rel="stylesheet" href="styles.css">');
    if (fonts && /^https?:\/\//.test(fonts) && !/fonts\.googleapis\.com/i.test(html)) {
      html = addToHead('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="' + fonts.replace(/"/g, '') + '">');
    }
    if (js && !/src=["'][^"']*main\.js["']/i.test(html)) {
      const tag = '<script src="main.js" defer></script>';
      html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, '  ' + tag + '\n</body>') : html + tag;
    }
    return { path: f.path, content: html };
  });
}


/** Put the project's own stylesheet inside the preview document, so the preview is styled by the design system. */
function withStylesheet(html: string, css: string): string {
  const block = `<style>\n${css}\n</style>`;
  if (/<style[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, m => m + '\n' + block);
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, m => m + '\n' + block);
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + block + '</head><body>' + html + '</body></html>';
}

/** Last-resort preview markup: a real, styled app shell rather than a blank pane. */
const FALLBACK_PREVIEW = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview</title></head>
<body>
<header class="app-head"><a href="#" class="brand">App</a><nav><a href="#">Overview</a><a href="#">Reports</a><a href="#">Settings</a></nav></header>
<main class="wrap">
  <section class="app-head"><div><h1>Overview</h1><p>Everything that needs your attention today.</p></div><button class="btn primary" id="new">New item</button></section>
  <div class="grid"><div class="card"><strong>12</strong><span>Open</span></div><div class="card"><strong>4</strong><span>In review</span></div><div class="card"><strong>37</strong><span>Done</span></div></div>
  <ul class="list" id="list"><li class="card"><strong>Login fails on Safari</strong><span>Maya - open - 2m ago</span></li><li class="card"><strong>Export drops the last row</strong><span>Ilya - pending - 1h ago</span></li><li class="card"><strong>Add SSO for enterprise</strong><span>Noah - open - 3h ago</span></li></ul>
</main>
<script>
document.getElementById('new').addEventListener('click', function () {
  var li = document.createElement('li'); li.className = 'card';
  li.innerHTML = '<strong>Untitled item</strong><span>Just now - draft</span>';
  document.getElementById('list').prepend(li);
});
</script>
</body></html>`;

/** Used only when the model forgets main.js: enhance whatever markup exists, never throw. */
const MAIN_JS = `(function () {
  var toggle = document.querySelector('[data-menu-toggle], .menu-toggle, .nav-toggle, .hamburger');
  var nav = document.querySelector('header nav, .nav, #nav');
  if (toggle && nav) toggle.addEventListener('click', function () {
    var open = nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-visible'); io.unobserve(e.target); } });
    }, { threshold: 0.12 });
    document.querySelectorAll('.reveal, [data-reveal]').forEach(function (el) { io.observe(el); });
  }
  document.querySelectorAll('[data-count]').forEach(function (el) {
    var target = parseFloat(el.getAttribute('data-count') || '0'), suffix = el.getAttribute('data-suffix') || '', start = null;
    function step(ts) { if (!start) start = ts; var p = Math.min(1, (ts - start) / 900); var v = target * (1 - Math.pow(1 - p, 3)); el.textContent = (target % 1 ? v.toFixed(1) : Math.round(v)) + suffix; if (p < 1) requestAnimationFrame(step); }
    if ('IntersectionObserver' in window) { var io2 = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { io2.unobserve(el); requestAnimationFrame(step); } }); }, { threshold: 0.4 }); io2.observe(el); }
    else el.textContent = target + suffix;
  });
  document.querySelectorAll('form').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var note = form.querySelector('.form-note') || document.createElement('p');
      note.className = 'form-note';
      note.textContent = 'Thanks - we will be in touch within one business day.';
      form.appendChild(note);
    });
  });
})();`;

function finalise(files: AppFile[], fonts = ''): AppFile[] {
  const seen = new Set<string>(); const out: AppFile[] = [];
  for (const f of files) { if (seen.has(f.path)) continue; seen.add(f.path); out.push({ path: f.path, content: f.content }); }
  const cleaned = cleanFiles(out);
  const pages = new Set(cleaned.map(f => f.path));
  // A nav link to a page the build never produced is a 404 in the preview; point those at "#".
  const linked = cleaned.map(f => f.content.includes('.html"')
    ? { ...f, content: f.content.replace(/href="([^"#:?]+\.html)"/gi, (m, target) => (pages.has(target) ? m : 'href="#"')) }
    : f);
  const repaired = linked.map(f => {
    if (!/\.html$/i.test(f.path) || /<\/html>/i.test(f.content) || !/^\s*<!doctype|^\s*<html/i.test(f.content)) return f;
    return { ...f, content: f.content.replace(/\s*$/, '') + (/<\/body>/i.test(f.content) ? '\n</html>' : '\n</body>\n</html>') };
  });
  return wire(repaired.map(f => (f.path === 'styles.css'
    ? { ...f, content: f.content + '\n\n/* ---- safety ---- */\nhtml,body{max-width:100%;overflow-x:hidden}\nimg,svg,video,iframe,table,pre{max-width:100%}\n.grid>*,.row>*,.cols>*{min-width:0}\npre,table{overflow-x:auto}\n@media (max-width:720px){\n  header nav ul,header .nav-links{position:static!important;display:none!important;width:auto!important}\n  header nav.open ul,header .nav-links.open{display:flex!important;flex-direction:column;gap:.5rem}\n  [class*="days"],[class*="tiers"],[class*="columns"],[class*="grid"]{grid-template-columns:1fr!important}\n  [class*="row"]{flex-wrap:wrap!important}\n}' }
    : f)), fonts);
}

/** True when the site came out as the built-in template rather than a generated page. */
function usedFallbackSite(r: BuildResult): boolean {
  const css = r.files.find(f => f.path === 'styles.css')?.content ?? '';
  const html = r.files.find(f => f.path === 'index.html')?.content ?? '';
  return css.startsWith(':root{--bg:#fbfaf8') || /Why teams switch/i.test(html);
}

export async function build(opts: { kind: Kind; prompt: string; model?: string; tier: string; ctx?: BuildCtx }): Promise<BuildResult> {
  const done = (r: BuildResult): BuildResult => ({ ...r, model: opts.ctx?.model ?? r.model });
  // Provider truncation is the main cause of the template fallback, and it is intermittent: one automatic second
  // attempt costs a little latency and turns "template again" into a real generated site most of the time.
  if (opts.kind === 'landing' || opts.kind === 'site') {
    const single = opts.kind === 'landing';
    const first = await buildSite(opts.prompt, opts.model, single, opts.ctx);
    if (!usedFallbackSite(first)) return done(first);
    const second = await buildSite(opts.prompt, opts.model, single, opts.ctx).catch(() => null);
    if (second && !usedFallbackSite(second)) { second.notes = [...(first.notes ?? []), 'First attempt fell back to the built-in template; retried and produced a generated site.']; second.steps = [...new Set([...(first.steps ?? []), ...(second.steps ?? [])])]; return done(second); }
    return done(second ?? first);
  }
  if (opts.kind === 'web') {
    const looksBuiltIn = (r: BuildResult) => (r.notes ?? []).some(n => /preview: replaced with the built-in shell|screens: fell back/.test(n));
    const first = await buildWeb(opts.prompt, opts.model, opts.ctx);
    if (!looksBuiltIn(first)) return done(first);
    const second = await buildWeb(opts.prompt, opts.model, opts.ctx).catch(() => null);
    if (second && !looksBuiltIn(second)) { second.notes = [...(first.notes ?? []), 'First attempt lost the generated screen; retried and produced a real app screen.']; second.steps = [...new Set([...(first.steps ?? []), ...(second.steps ?? [])])]; return done(second); }
    return done(second ?? first);
  }
  return done(await buildMobile(opts.prompt, opts.model, opts.ctx));
}

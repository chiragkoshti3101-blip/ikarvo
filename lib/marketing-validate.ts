/**
 * Validation and normalisation for every Marketing content generator.
 *
 * The AI wrapper in `lib/growth.ts` parses JSON but does not check the shape, and the hosted provider
 * (Inception Mercury) truncates long answers at roughly 3.5–5k characters. That combination is how a
 * "successful" generation ends up rendering as a blank panel: `{posts: []}`, half an article, two emails.
 *
 * This module is deliberately dependency-free (no imports) so it can be unit-tested directly with
 * `node --experimental-strip-types` and reused from every route:
 *  - `norm*()` take whatever the model returned (`unknown`) and either return a complete value or the
 *    exact list of reasons it is not usable. Small, safe fixes (trim to a character limit, derive a
 *    slug, coerce a channel, spread posts across the requested window) are applied and reported in
 *    `notes`; content that is genuinely missing is never invented — it becomes an issue instead.
 *  - `generateValidated()` runs the bounded generate → parse → validate retry loop with a reduced token
 *    budget and a "return only JSON" reminder on the retry, and turns a persistent failure into an
 *    actionable 422 instead of a half-empty success.
 */

/* ------------------------------------------------------------------ shared */

export type Norm<T> = { ok: boolean; value: T; issues: string[]; notes: string[] };

const failShape = <T>(value: T, issues: string[], notes: string[] = []): Norm<T> => ({ ok: issues.length === 0, value, issues, notes });

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const recs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRec) : []);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const text = (v: unknown, max = 6000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const textList = (v: unknown, max = 300, cap = 40): string[] =>
  arr(v).map(x => text(x, max)).filter(Boolean).slice(0, cap);

export const num = (v: unknown, lo: number, hi: number, dflt: number): number => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
};

export const countWords = (s: string): number => (s.trim().match(/\S+/g) ?? []).length;
const keyOf = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Trim to a character limit at a word boundary, keeping the result inside the limit. */
export function clampText(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, Math.max(1, max - 1));
  const cut = head.lastIndexOf(' ');
  const body = (cut >= Math.floor(max * 0.5) ? head.slice(0, cut) : head).replace(/[\s,;:.\-–—]+$/, '');
  return `${body}…`;
}

export function slugify(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
}

/* ------------------------------------------------------------------ campaign */

export type CampaignAngle = { name: string; message: string };
export type CampaignEmail = { subject: string; body: string };
export type CampaignAd = { platform: string; primary: string; headline: string };
export type Campaign = { positioning: string; headline: string; subhead: string; angles: CampaignAngle[]; emails: CampaignEmail[]; adCopy: CampaignAd[] };

/** How many launch emails a campaign of `days` days should carry (2 for a 3-day sprint, 5 for 30 days). */
export const campaignEmailTarget = (days: number): number => Math.min(5, Math.max(2, Math.ceil(num(days, 3, 30, 14) / 7)));

/** Minimum posts a calendar must contain. A 3-day sprint should not need 8 posts; 14+ days needs 8. */
export const socialPostMin = (days: number): number => Math.min(8, Math.max(3, Math.ceil(num(days, 3, 30, 14) * 0.6)));
/** How many posts to ask for in the first pass: the minimum plus a little slack (never more than 12). */
export const socialPostTarget = (days: number): number => {
  const d = num(days, 3, 30, 14);
  return Math.min(12, Math.max(socialPostMin(d), d >= 14 ? 10 : Math.min(7, socialPostMin(d) + 2)));
};

export function normCampaign(raw: unknown, days = 14): Norm<Campaign> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The campaign was not a JSON object.');

  const positioning = text(r.positioning, 1500);
  if (positioning.length < 12) issues.push('positioning is missing or too short.');
  const headline = text(r.headline, 200);
  if (headline.length < 4) issues.push('headline is missing.');
  const subhead = text(r.subhead, 400);
  if (subhead.length < 4) issues.push('subhead is missing.');

  const anglesRaw = recs(r.angles);
  const angles = anglesRaw.map(a => ({ name: text(a.name, 120), message: text(a.message, 600) })).filter(a => a.name && a.message).slice(0, 6);
  if (angles.length < anglesRaw.length) notes.push(`${anglesRaw.length - angles.length} incomplete angle(s) dropped.`);
  if (angles.length < 2) issues.push(`only ${angles.length} usable angle(s); at least 2 are required.`);

  const target = campaignEmailTarget(days);
  const emailsRaw = recs(r.emails);
  const emails = emailsRaw.map(e => ({ subject: text(e.subject, 180), body: text(e.body, 4000) })).filter(e => e.subject && e.body);
  if (emails.length < emailsRaw.length) notes.push(`${emailsRaw.length - emails.length} incomplete email(s) dropped.`);
  if (emails.length > 8) notes.push(`kept the first 8 of ${emails.length} emails.`);
  if (emails.length < target) issues.push(`only ${emails.length} email(s); a ${num(days, 3, 30, 14)}-day campaign needs ${target}.`);

  const adsRaw = recs(r.adCopy);
  const adCopy = adsRaw.map(a => ({ platform: text(a.platform, 60) || 'Meta', primary: text(a.primary, 500), headline: text(a.headline, 120) })).filter(a => a.primary && a.headline).slice(0, 8);
  if (adCopy.length < adsRaw.length) notes.push(`${adsRaw.length - adCopy.length} incomplete ad variant(s) dropped.`);
  if (adCopy.length < 3) issues.push(`only ${adCopy.length} ad variant(s); at least 3 are required.`);

  return failShape({ positioning, headline, subhead, angles, emails: emails.slice(0, 8), adCopy }, issues, notes);
}

/* ------------------------------------------------------------------ social */

export const SOCIAL_CHANNELS = ['X', 'LinkedIn', 'Threads', 'Bluesky', 'Facebook', 'Instagram', 'TikTok'] as const;
export type SocialChannel = (typeof SOCIAL_CHANNELS)[number];
export const CHANNEL_LIMITS: Record<SocialChannel, number> = { X: 280, LinkedIn: 3000, Threads: 500, Bluesky: 300, Facebook: 5000, Instagram: 2200, TikTok: 2200 };
export type SocialPost = { channel: SocialChannel; dayOffset: number; time: string; text: string; hashtags: string[] };

const channelOf = (v: unknown): SocialChannel | null => {
  const s = text(v, 40).toLowerCase();
  if (['x', 'twitter', 'twitter/x', 'x/twitter', 'tweet'].includes(s)) return 'X';
  if (s === 'linkedin' || s === 'li') return 'LinkedIn';
  if (s === 'threads') return 'Threads';
  if (s === 'bluesky' || s === 'bsky') return 'Bluesky';
  if (s === 'facebook' || s === 'fb') return 'Facebook';
  if (s === 'instagram' || s === 'ig' || s === 'insta') return 'Instagram';
  if (s === 'tiktok' || s === 'tik tok') return 'TikTok';
  return null;
};

function normalizeTime(v: unknown): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text(v, 8));
  if (!m) return '10:00';
  const h = Math.min(23, Number(m[1])); const min = Math.min(59, Number(m[2]));
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** `partial` accepts a short answer so a top-up can fill the gap; the final pass is always strict. */
export function normSocial(raw: unknown, days = 14, opts: { partial?: boolean; cap?: number } = {}): Norm<{ posts: SocialPost[] }> {
  const issues: string[] = []; const notes: string[] = [];
  const window = num(days, 3, 30, 14);
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The social plan was not a JSON object.');

  const rawPosts = recs(r.posts);
  const posts: SocialPost[] = [];
  const seen = new Set<string>();
  let dropped = 0; let duplicates = 0;
  for (const p of rawPosts) {
    const channel = channelOf(p.channel);
    const body = text(p.text, 6000);
    if (!channel || !body) { dropped++; continue; }
    const key = body.toLowerCase().replace(/\s+/g, ' ').trim();
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    const limited = body.length > CHANNEL_LIMITS[channel] ? clampText(body, CHANNEL_LIMITS[channel]) : body;
    posts.push({
      channel, dayOffset: num(p.dayOffset ?? p.day, 0, window - 1, 0), time: normalizeTime(p.time),
      text: limited, hashtags: textList(p.hashtags, 60, 8).map(h => h.replace(/^#+/, '')).filter(Boolean),
    });
  }
  if (dropped) notes.push(`${dropped} post(s) with an unknown channel or empty text dropped.`);
  if (duplicates) notes.push(`${duplicates} duplicate post(s) merged.`);
  const min = socialPostMin(window);
  if (!opts.partial) {
    if (posts.length < min) issues.push(`only ${posts.length} usable post(s); at least ${min} are required for a ${window}-day plan.`);
  } else if (!posts.length) issues.push('no usable posts were returned.');

  let kept = posts.sort((a, b) => a.dayOffset - b.dayOffset);
  const cap = Math.min(12, Math.max(1, opts.cap ?? 12));
  if (kept.length > cap) {
    // Keep an even sample across the window rather than the first `cap`, so late days stay covered.
    const step = kept.length / cap;
    kept = Array.from({ length: cap }, (_, i) => kept[Math.floor(i * step)]).filter(Boolean);
    notes.push(`sampled ${cap} of ${posts.length} posts across the window.`);
  }
  // Spread the posts across the whole requested window: first post day 0, last post day days-1.
  if (kept.length >= 2) {
    const before = kept.map(p => p.dayOffset).join(',');
    kept = kept.map((p, i) => ({ ...p, dayOffset: Math.round(i * (window - 1) / (kept.length - 1)) }));
    if (before !== kept.map(p => p.dayOffset).join(',')) notes.push(`day offsets re-spread across days 0-${window - 1}.`);
  } else if (kept.length === 1) kept = [{ ...kept[0], dayOffset: 0 }];

  return failShape({ posts: kept }, issues, notes);
}

/* ------------------------------------------------------------------ listing */

export type Listing = { name: string; tagline: string; description: string; firstComment: string; topics: string[]; features: string[]; faq: { q: string; a: string }[] };
export const LISTING_LIMITS = { tagline: 60, description: 260 } as const;

/** Minimum counts for a complete Store listing. */
export const LISTING_MIN = { faq: 3, topics: 2, features: 3, firstComment: 20, tagline: 8, description: 120 } as const;
/** A description shorter than this is still usable on a launch page (the hard floor), but a top-up should expand it. */
const LISTING_DESCRIPTION_FLOOR = 40;

/** `partial` accepts whatever came back so a top-up can fill the gaps; the final pass is always strict. */
export function normListing(raw: unknown, opts: { partial?: boolean } = {}): Norm<Listing> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The listing was not a JSON object.');

  const name = text(r.name, 80);
  if (name.length < 2) issues.push('name is missing.');

  const taglineRaw = text(r.tagline ?? r.shortDescription, 300);
  const tagline = clampText(taglineRaw, LISTING_LIMITS.tagline);
  if (taglineRaw && tagline !== taglineRaw) notes.push(`tagline trimmed to ${LISTING_LIMITS.tagline} characters.`);

  const descRaw = text(r.description ?? r.desc ?? r.longDescription, 2000);
  const description = clampText(descRaw, LISTING_LIMITS.description);
  if (descRaw && description !== descRaw) notes.push(`description trimmed to ${LISTING_LIMITS.description} characters.`);

  const firstComment = text(r.firstComment, 2000);
  const topics = textList(r.topics, 40, 10).slice(0, 5);
  const features = textList(r.features, 140, 20).slice(0, 10);
  const faqRaw = recs(r.faq);
  const faq = faqRaw.map(f => ({ q: text(f.q ?? f.question, 200), a: text(f.a ?? f.answer, 1200) })).filter(f => f.q && f.a).slice(0, 8);
  if (faqRaw.length && faq.length < faqRaw.length) notes.push(`${faqRaw.length - faq.length} incomplete FAQ pair(s) dropped.`);

  if (!opts.partial) {
    if (tagline.length < LISTING_MIN.tagline) issues.push('tagline is missing or too short.');
    if (description.length < LISTING_DESCRIPTION_FLOOR) issues.push('description is missing or too short.');
    if (firstComment.length < LISTING_MIN.firstComment) issues.push('firstComment (the maker comment) is missing.');
    if (topics.length < LISTING_MIN.topics) issues.push(`only ${topics.length} topic(s); at least ${LISTING_MIN.topics} are required.`);
    if (features.length < LISTING_MIN.features) issues.push(`only ${features.length} feature bullet(s); at least ${LISTING_MIN.features} are required.`);
    if (faq.length < LISTING_MIN.faq) issues.push(`only ${faq.length} FAQ pair(s); at least ${LISTING_MIN.faq} are required.`);
  } else if (!tagline && !description && !features.length && !faq.length) {
    issues.push('the listing came back empty.');
  }

  return failShape({ name, tagline, description, firstComment, topics, features, faq }, issues, notes);
}

/* ------------------------------------------------------------------ article */

export type Article = { title: string; slug: string; metaDescription: string; keyword: string; outline: string[]; markdown: string; faqSchema: { q: string; a: string }[] };

/** Minimum word count for an article at the requested length: a usable 600-word floor, capped for provider truncation. */
export const articleMinWords = (words: number): number => Math.max(600, Math.min(900, Math.round(num(words, 600, 2500, 1200) * 0.6)));

export function normArticle(raw: unknown, words = 1200): Norm<Article> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The article was not a JSON object.');

  const title = text(r.title, 200);
  if (title.length < 10) issues.push('title is missing or too short.');

  let slug = text(r.slug, 120).toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    const derived = slugify(title);
    if (derived) { notes.push('slug derived from the title.'); slug = derived; }
  }
  if (!slug) issues.push('slug is missing and could not be derived.');

  const metaRaw = text(r.metaDescription, 400);
  const metaDescription = clampText(metaRaw, 155);
  if (metaRaw && metaDescription !== metaRaw) notes.push('metaDescription trimmed to 155 characters.');
  if (metaDescription.length < 50) issues.push('metaDescription is missing or shorter than 50 characters.');

  const keyword = text(r.keyword, 120);
  if (!keyword) issues.push('keyword is missing.');

  const outline = textList(r.outline, 300, 12).filter(s => s.length >= 3);
  if (outline.length < 4) issues.push(`only ${outline.length} outline section(s); at least 4 are required.`);

  const markdown = text(r.markdown, 60000);
  const mdWords = countWords(markdown);
  const need = articleMinWords(words);
  if (mdWords < need) issues.push(`markdown is ${mdWords} word(s); at least ${need} are required.`);

  const faqRaw = recs(r.faqSchema);
  const faqSchema = faqRaw.map(f => ({ q: text(f.q ?? f.question, 240), a: text(f.a ?? f.answer, 1500) })).filter(f => f.q && f.a).slice(0, 8);
  if (faqSchema.length < 3) issues.push(`only ${faqSchema.length} FAQ schema pair(s); at least 3 are required.`);

  return failShape({ title, slug, metaDescription, keyword, outline, markdown, faqSchema }, issues, notes);
}

/* ------------------------------------------------------------------ headlines */

export type HeadlineVariant = { headline: string; subhead: string; angle: string; hypothesis: string };
export type HeadlineSet = { variants: HeadlineVariant[]; metric: string; notes: string };

export function normHeadlines(raw: unknown): Norm<HeadlineSet> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The variant set was not a JSON object.');

  const rawVariants = recs(r.variants);
  const variants = rawVariants.map(v => ({
    headline: text(v.headline, 160), subhead: text(v.subhead, 400), angle: text(v.angle, 160), hypothesis: text(v.hypothesis, 400),
  })).filter(v => v.headline && v.subhead && v.angle).slice(0, 8);
  if (variants.length < rawVariants.length) notes.push(`${rawVariants.length - variants.length} incomplete variant(s) dropped.`);
  if (variants.length < 5) issues.push(`only ${variants.length} usable variant(s); at least 5 are required.`);

  let metric = text(r.metric, 200);
  if (!metric) { metric = 'Click-through rate (CTR)'; notes.push('metric defaulted to CTR.'); }
  const n = text(r.notes, 1000);
  return failShape({ variants, metric, notes: n }, issues, notes);
}

/* ------------------------------------------------------------------ outreach */

export type Outreach = { subject: string; message: string; followUp: string };

export function normOutreach(raw: unknown): Norm<Outreach> {
  const issues: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The outreach draft was not a JSON object.');
  const subject = text(r.subject, 200);
  const message = text(r.message, 5000);
  const followUp = text(r.followUp, 3000);
  if (subject.length < 3) issues.push('subject is missing.');
  if (message.length < 60) issues.push('message is missing or too short to send.');
  if (followUp.length < 20) issues.push('followUp is missing.');
  return failShape({ subject, message, followUp }, issues);
}

/* ------------------------------------------------------------------ sequence */

export type SequenceEmail = { day: number; trigger: string; subjectA: string; subjectB: string; preview: string; body: string; cta: string; job: string };
export type Sequence = { goal: string; audience: string; emails: SequenceEmail[]; metrics: string[]; exitRule: string };

export function normSequence(raw: unknown, count = 5): Norm<Sequence> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The sequence was not a JSON object.');

  const want = num(count, 5, 7, 5);
  const rawEmails = recs(r.emails);
  const emails = rawEmails.map(e => ({
    day: num(e.day, 0, 90, 0), trigger: text(e.trigger, 200) || 'After sign-up', subjectA: text(e.subjectA, 200), subjectB: text(e.subjectB, 200),
    preview: text(e.preview, 300), body: text(e.body, 6000), cta: text(e.cta, 300), job: text(e.job, 200),
  })).filter(e => e.subjectA && e.body.length >= 40).sort((a, b) => a.day - b.day);
  if (emails.length < rawEmails.length) notes.push(`${rawEmails.length - emails.length} incomplete email(s) dropped.`);
  if (emails.length > 7) notes.push(`kept the 7 earliest of ${emails.length} emails.`);
  if (emails.length < want) issues.push(`the sequence has ${emails.length} usable email(s); it needs ${want} (allowed 5-7).`);

  const goal = text(r.goal, 400);
  if (goal.length < 5) issues.push('goal is missing.');
  const audience = text(r.audience, 400);
  if (audience.length < 5) issues.push('audience is missing.');

  const metrics = textList(r.metrics, 240, 8);
  if (metrics.length < 2) issues.push(`only ${metrics.length} success metric(s); at least 2 are required.`);

  const exitRule = text(r.exitRule, 400);
  if (exitRule.length < 10) issues.push('exitRule is missing.');

  return failShape({ goal, audience, emails: emails.slice(0, 7), metrics, exitRule }, issues, notes);
}

/* ------------------------------------------------------------------ launch */

export type LaunchTask = { day: number; task: string; channel: string; owner: string; tab: string; done_when: string };
export type LaunchPhase = { name: string; window: string; tasks: LaunchTask[] };
export type Launch = { launchDate: string; narrative: string; phases: LaunchPhase[]; risks: string[]; successMetrics: { metric: string; target: string }[] };

export const LAUNCH_TABS = 'strategy|crawl|visibility|competitors|community|articles|ugc|campaign|listing|voice|calendar|influencers|backlinks|hn|analytics|report|tools|email|budget'.split('|');

export function normLaunch(raw: unknown): Norm<Launch> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The launch plan was not a JSON object.');

  const phasesRaw = recs(r.phases);
  const phases: LaunchPhase[] = [];
  for (const p of phasesRaw) {
    const name = text(p.name, 120);
    const tasksRaw = recs(p.tasks);
    const tasks = tasksRaw.map(t => {
      const tab = text(t.tab, 40).toLowerCase();
      return {
        day: num(t.day, -30, 30, 0), task: text(t.task, 400), channel: text(t.channel, 80) || 'Own channels',
        owner: text(t.owner, 80) || 'You', tab: LAUNCH_TABS.includes(tab) ? tab : 'strategy', done_when: text(t.done_when, 300) || 'Task is complete',
      };
    }).filter(t => t.task.length >= 3).sort((a, b) => a.day - b.day);
    if (!name || !tasks.length) continue;
    const window = text(p.window, 80) || `T${Math.min(...tasks.map(t => t.day))} → T+${Math.max(...tasks.map(t => t.day))}`;
    phases.push({ name, window, tasks });
  }
  if (phases.length < 3) issues.push(`only ${phases.length} phase(s); at least 3 are required.`);
  const totalTasks = phases.reduce((a, p) => a + p.tasks.length, 0);
  if (totalTasks < 6) issues.push(`only ${totalTasks} task(s); at least 6 are required.`);

  const narrative = text(r.narrative, 1500);
  if (narrative.length < 20) issues.push('narrative is missing.');

  const risks = textList(r.risks, 300, 8);
  if (risks.length < 2) issues.push(`only ${risks.length} risk(s); at least 2 are required.`);

  const metricsRaw = recs(r.successMetrics);
  const successMetrics = metricsRaw.map(m => ({ metric: text(m.metric, 200), target: text(m.target, 200) })).filter(m => m.metric && m.target).slice(0, 8);
  if (successMetrics.length < 2) issues.push(`only ${successMetrics.length} success metric(s); at least 2 are required.`);

  const launchDate = text(r.launchDate, 40);
  return failShape({ launchDate, narrative, phases, risks, successMetrics }, issues, notes);
}

/* ------------------------------------------------------------------ ugc */

export type UgcDraft = { title: string; persona: string; setting: string; hook: string; script: { t: string; line: string; shot: string }[]; caption: string; hashtags: string[]; videoPrompt: string };
export type Ugc = { drafts: UgcDraft[] };

export function normUgc(raw: unknown, count = 3): Norm<Ugc> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The UGC batch was not a JSON object.');

  const want = num(count, 1, 6, 3);
  const rawDrafts = recs(r.drafts);
  const drafts: UgcDraft[] = [];
  for (const d of rawDrafts) {
    const hook = text(d.hook, 400);
    const script = recs(d.script).map(s => ({ t: text(s.t, 20), line: text(s.line, 500), shot: text(s.shot, 300) })).filter(s => s.line && s.t);
    if (!hook || script.length < 3) continue;
    const videoPrompt = text(d.videoPrompt, 1200);
    const title = text(d.title, 160) || hook.slice(0, 80);
    drafts.push({
      title, persona: text(d.persona, 200) || 'Customer archetype', setting: text(d.setting, 200) || 'Phone, natural light',
      hook, script, caption: text(d.caption, 600), hashtags: textList(d.hashtags, 60, 10).map(h => h.replace(/^#+/, '')).filter(Boolean), videoPrompt,
    });
  }
  if (drafts.length < rawDrafts.length) notes.push(`${rawDrafts.length - drafts.length} incomplete draft(s) dropped.`);
  if (drafts.length < want) issues.push(`only ${drafts.length} complete draft(s); ${want} were requested.`);
  if (drafts.length > want) notes.push(`kept ${want} of ${drafts.length} drafts.`);
  const missingPrompts = drafts.filter(d => !d.videoPrompt).length;
  if (missingPrompts) notes.push(`${missingPrompts} draft(s) have no videoPrompt; rendering them will ask you for a prompt.`);
  return failShape({ drafts: drafts.slice(0, want) }, issues, notes);
}

/* ------------------------------------------------------------------ reply */

export type Reply = { fit: 'strong' | 'weak' | 'none'; why: string; reply: string };

export function normReply(raw: unknown): Norm<Reply> {
  const issues: string[] = []; const notes: string[] = [];
  const r = isRec(raw) ? raw : {};
  if (!isRec(raw)) issues.push('The reply draft was not a JSON object.');
  const rawFit = text(r.fit, 20).toLowerCase();
  const fit = (['strong', 'weak', 'none'] as const).includes(rawFit as Reply['fit']) ? (rawFit as Reply['fit']) : 'weak';
  if (fit !== rawFit) notes.push('fit defaulted to "weak".');
  const why = text(r.why, 600);
  if (why.length < 5) issues.push('why (the fit explanation) is missing.');
  const reply = text(r.reply, 4000);
  if (reply.length < 40) issues.push('reply is missing or too short to post.');
  return failShape({ fit, why, reply }, issues, notes);
}

/* ------------------------------------------------------------------ validated generation loop */

export type GenerateArgs = { system: string; user: string; maxTokens: number; temperature: number };
export type GenerateOutput = { content: string; model?: string; finish?: string };

export type GenerateValidatedOpts<T> = {
  /** Human label used in the failure message, e.g. "article". */
  what: string;
  system: string;
  user: string;
  maxTokens: number;
  /** Total model attempts. Default 2 (one generation + one repair). */
  attempts?: number;
  /** Base sampling temperature (default 0.6; retries cap at 0.3). */
  temperature?: number;
  /** Provider call. Throws on provider errors (anything with a numeric `status` is surfaced as-is). */
  generate: (a: GenerateArgs) => Promise<GenerateOutput>;
  /** JSON parser; throws when the text is not JSON. */
  parse: (text: string) => unknown;
  norm: (raw: unknown) => Norm<T>;
};

export type GenerateValidatedResult<T> =
  | { ok: true; value: T; notes: string[]; model: string; degraded?: boolean }
  | { ok: false; status: number; message: string };

const errStatus = (e: unknown): number => {
  const s = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
  return typeof s === 'number' && s >= 400 ? s : 0;
};
const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Generate JSON, parse it, validate/normalise it, and retry once with a smaller token budget when the
 * answer is missing content. A provider error (429 quota, 503) is returned immediately with the
 * provider's message; a persistent shape failure becomes a 422 that tells the user what to do.
 */
export async function generateValidated<T>(o: GenerateValidatedOpts<T>): Promise<GenerateValidatedResult<T>> {
  const attempts = Math.max(1, o.attempts ?? 2);
  let user = o.user;
  let last = '';
  for (let attempt = 0; attempt < attempts; attempt++) {
    const maxTokens = attempt === 0 ? o.maxTokens : Math.max(1200, Math.round(o.maxTokens * 0.6));
    let out: GenerateOutput;
    try {
      out = await o.generate({ system: o.system, user, maxTokens, temperature: attempt ? Math.min(o.temperature ?? 0.6, 0.3) : (o.temperature ?? 0.6) });
    } catch (e) {
      const status = errStatus(e);
      if (status) return { ok: false, status, message: errMessage(e) };
      last = errMessage(e);
      continue;
    }
    let raw: unknown;
    try {
      raw = o.parse(out.content);
    } catch {
      last = out.finish === 'length' ? 'The answer was cut off before the JSON was complete.' : 'The answer was not valid JSON.';
      user = `${o.user}\n\nThe previous answer was rejected: ${last} Return ONLY one valid JSON object that exactly follows the schema in the instructions, every field filled, no prose outside the JSON.${out.finish === 'length' ? ' Keep the content compact so it fits the output limit.' : ''}`;
      continue;
    }
    const n = o.norm(raw);
    if (n.ok) return { ok: true, value: n.value, notes: n.notes, model: out.model ?? '' };
    last = n.issues.join(' ');
    user = `${o.user}\n\nThe previous answer was rejected: ${last} Return ONLY one valid JSON object that exactly follows the schema in the instructions. Every required field must be filled and every array must have the required number of complete items.${out.finish === 'length' ? ' The previous answer hit the length limit: be complete but more compact.' : ''}`;
  }
  return {
    ok: false,
    status: 422,
    message: `The AI could not produce a complete ${o.what}: ${last || 'the answer came back incomplete'}. Nothing was charged. Try again; if it keeps happening, make the request smaller (for example a shorter article or fewer days).`,
  };
}

/* ------------------------------------------------------------------ targeted top-up */

export type GenerateDeps = {
  generate: (a: GenerateArgs) => Promise<GenerateOutput>;
  parse: (text: string) => unknown;
};

const socialFailure = (days: number, count: number, why: string): Extract<GenerateValidatedResult<never>, { ok: false }> => {
  const min = socialPostMin(days);
  const detail = why || `only ${count} usable post(s); a ${days}-day plan needs at least ${min}`;
  return {
    ok: false, status: 422,
    message: `The AI could not produce a complete social calendar: ${detail} It already tried one targeted top-up for the missing posts and still fell short. Nothing was charged. Try again; if it keeps happening, pick a shorter plan.`,
  };
};

/**
 * Social calendar with one bounded top-up. A short first answer is not thrown away: one small follow-up
 * call asks for exactly the missing number of posts (on day offsets not yet covered), the two answers are
 * merged, deduplicated and re-spread across the window, and only then validated strictly. A provider error
 * (429/503) is surfaced as-is; a persistent shortfall is the honest 422.
 */
export async function generateSocialCalendar(o: GenerateDeps & { days: number; system: string; user: string; maxTokens: number }): Promise<GenerateValidatedResult<{ posts: SocialPost[] }>> {
  const days = num(o.days, 3, 30, 14);
  const min = socialPostMin(days);
  const first = await generateValidated<{ posts: SocialPost[] }>({
    what: 'social calendar', system: o.system, user: o.user, maxTokens: o.maxTokens,
    generate: o.generate, parse: o.parse, norm: raw => normSocial(raw, days, { partial: true, cap: 12 }),
  });
  if (!first.ok) return first;
  const notes = [...first.notes];
  let posts = first.value.posts;
  if (posts.length < min) {
    const covered = [...new Set(posts.map(p => p.dayOffset))].sort((a, b) => a - b);
    const need = Math.min(12 - posts.length, min - posts.length);
    const ask = Math.max(2, Math.min(6, need + 2));
    const top = await generateValidated<{ posts: SocialPost[] }>({
      what: 'social calendar top-up', maxTokens: Math.min(2000, Math.max(1200, Math.round(o.maxTokens * 0.7))), attempts: 2,
      system: `${o.system}\n\nThis is a TOP-UP request: return ONLY additional posts that are not already in the calendar.`,
      user: `An earlier answer produced ${posts.length} usable posts for this ${days}-day plan (days already covered: ${covered.join(', ')}).\nWrite exactly ${ask} ADDITIONAL posts with dayOffset values spread over days 0-${days - 1}; do not repeat the existing posts.\nReturn ONLY JSON shaped exactly like {"posts":[{"channel":string,"dayOffset":number,"time":"HH:MM","text":string,"hashtags":[string]}]}.`,
      generate: o.generate, parse: o.parse, norm: raw => normSocial(raw, days, { partial: true, cap: 12 }),
    });
    if (top.ok) {
      const seen = new Set(posts.map(p => keyOf(p.text)));
      const extra = top.value.posts.filter(p => { const k = keyOf(p.text); if (seen.has(k)) return false; seen.add(k); return true; });
      if (extra.length) { posts = posts.concat(extra); notes.push(`Added ${extra.length} more post(s) in a targeted top-up so the ${days}-day plan is complete.`); }
      notes.push(...top.notes);
    } else if (top.status === 429 || top.status >= 500) {
      return top;
    } else {
      notes.push('The targeted top-up for the missing posts did not come back complete.');
    }
  }
  const final = normSocial({ posts }, days);
  if (final.ok) return { ok: true, value: final.value, notes: [...notes, ...final.notes], model: first.model };
  // A real, usable calendar is still an artifact: never throw a few good posts away as a 422. Accept the
  // shortfall (down to the absolute floor of 3), label it, and let the user rerun to fill the rest.
  const finalPosts = final.value.posts;
  if (finalPosts.length >= Math.min(3, min)) {
    return {
      ok: true, degraded: true, value: { posts: finalPosts }, model: first.model,
      notes: [...notes, ...final.notes, `Only ${finalPosts.length} posts came back for a ${days}-day plan (a full plan asks for ${min}). They are in your calendar — run it again to fill the remaining days, or write the gaps in the composer.`],
    };
  }
  return socialFailure(days, finalPosts.length, final.issues.join(' '));
}

type ListingTopUpShape = { tagline: string; description: string; faq: { q: string; a: string }[]; topics: string[]; features: string[]; firstComment: string };
type ListingGap = { tagline: boolean; description: boolean; faq: number; topics: number; features: number; firstComment: boolean };

const normListingTopUp = (missing: ListingGap) => (raw: unknown): Norm<ListingTopUpShape> => {
  const r = isRec(raw) ? raw : {};
  const tagline = clampText(text(r.tagline ?? r.shortDescription, 300), LISTING_LIMITS.tagline);
  const description = clampText(text(r.description ?? r.desc ?? r.longDescription, 2000), LISTING_LIMITS.description);
  const faq = recs(r.faq).map(f => ({ q: text(f.q ?? f.question, 200), a: text(f.a ?? f.answer, 1200) })).filter(f => f.q && f.a).slice(0, Math.max(2, missing.faq + 2));
  const topics = textList(r.topics, 40, 10).slice(0, Math.max(1, missing.topics + 2));
  const features = textList(r.features, 140, 20).slice(0, Math.max(1, missing.features + 2));
  const firstComment = text(r.firstComment, 2000);
  const ok = !!(tagline || description || faq.length || topics.length || features.length || firstComment);
  return { ok, value: { tagline, description, faq, topics, features, firstComment }, issues: ok ? [] : ['The top-up answer had no tagline, description, FAQ pairs, topics, features or firstComment.'], notes: [] };
};

/** Keep the best (longest) usable description: a short-but-valid first answer is expanded, never discarded. */
const bestDescription = (current: string, incoming: string): string => {
  const a = clampText(current, LISTING_LIMITS.description);
  const b = clampText(incoming, LISTING_LIMITS.description);
  const usable = [a, b].filter(x => x.length >= LISTING_DESCRIPTION_FLOOR);
  if (usable.length) return usable.sort((x, y) => y.length - x.length)[0];
  return b.length > a.length ? b : a;
};

/** Merge the best fields across every partial pass: usable tagline, longest description, unioned lists. */
const mergeListings = (passes: Listing[]): Listing => {
  const all = passes.filter(Boolean);
  const longest = (pick: (l: Listing) => string, floor = 0, cap = Number.MAX_SAFE_INTEGER): string => {
    const vals = all.map(pick).map(v => v.trim());
    const inRange = vals.filter(v => v.length >= floor && v.length <= cap).sort((a, b) => b.length - a.length);
    return inRange[0] ?? vals.filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? '';
  };
  const union = (pick: (l: Listing) => string[], cap: number): string[] => {
    const seen = new Set<string>(); const out: string[] = [];
    for (const p of all) for (const x of pick(p)) { const k = keyOf(x); if (!k || seen.has(k)) continue; seen.add(k); out.push(x); if (out.length >= cap) return out; }
    return out;
  };
  const faq: Listing['faq'] = [];
  for (const p of all) for (const f of p.faq) { if (faq.length >= 5) break; if (!faq.some(x => keyOf(x.q) === keyOf(f.q))) faq.push(f); }
  return {
    name: all.map(p => p.name).find(n => n.length >= 2) ?? '',
    tagline: longest(p => p.tagline, LISTING_MIN.tagline, LISTING_LIMITS.tagline) || longest(p => p.tagline),
    description: longest(p => p.description, LISTING_DESCRIPTION_FLOOR) || longest(p => p.description),
    firstComment: longest(p => p.firstComment, LISTING_MIN.firstComment) || longest(p => p.firstComment),
    topics: union(p => p.topics, 4),
    features: union(p => p.features, 5),
    faq,
  };
};

/** Human-readable list of the fields that are thinner than the full contract, e.g. "features 1/3, FAQ 2/3". */
const thinFields = (l: Listing): string[] => [
  l.features.length < LISTING_MIN.features ? `features ${l.features.length}/${LISTING_MIN.features}` : '',
  l.faq.length < LISTING_MIN.faq ? `FAQ ${l.faq.length}/${LISTING_MIN.faq}` : '',
  l.topics.length < LISTING_MIN.topics ? `topics ${l.topics.length}/${LISTING_MIN.topics}` : '',
  l.firstComment.length < LISTING_MIN.firstComment ? `firstComment ${l.firstComment.length}/${LISTING_MIN.firstComment} chars` : '',
  l.description.length < LISTING_MIN.description ? `description ${l.description.length}/${LISTING_MIN.description} chars` : '',
  l.tagline.length < LISTING_MIN.tagline ? `tagline ${l.tagline.length}/${LISTING_MIN.tagline} chars` : '',
].filter(Boolean);

const LISTING_CONTRACT = 'name (2+ chars); tagline 8-60 chars; description 120-260 chars; firstComment (the maker comment) 20+ chars; topics 2-4 strings; features exactly 3-5 strings; faq exactly 3-5 objects {"q":string,"a":string}';

/**
 * Store listing with a bounded convergence ladder instead of a dead end:
 *  1. first answer (partial) — kept even when short;
 *  2. one targeted top-up naming every still-missing field with its exact requirement;
 *  3. if strict gaps remain, ONE full rewrite with the whole contract at a lower temperature and a bigger budget;
 * then the best fields from every pass are merged. A complete listing is returned strictly; a usable-but-thin
 * listing is returned best-effort with `degraded:true` and a "some details are thin" note; the honest 422 is
 * reserved for nothing usable at all (no name or no usable tagline), and the route refunds that case.
 */
export async function generateListingDoc(o: GenerateDeps & { system: string; user: string; maxTokens: number }): Promise<GenerateValidatedResult<Listing>> {
  const first = await generateValidated<Listing>({
    what: 'launch listing', system: o.system, user: o.user, maxTokens: o.maxTokens,
    generate: o.generate, parse: o.parse, norm: raw => normListing(raw, { partial: true }),
  });
  if (!first.ok) return first;
  const notes = [...first.notes];
  const passes: Listing[] = [first.value];
  let l = first.value;

  const gap = (): ListingGap => ({
    tagline: l.tagline.length < LISTING_MIN.tagline,
    description: l.description.length < LISTING_MIN.description,
    faq: Math.max(0, LISTING_MIN.faq - l.faq.length),
    topics: Math.max(0, LISTING_MIN.topics - l.topics.length),
    features: Math.max(0, LISTING_MIN.features - l.features.length),
    firstComment: l.firstComment.length < LISTING_MIN.firstComment,
  });
  const missingFields = (m: ListingGap): string[] => [
    m.tagline ? 'tagline' : '', m.description ? 'description' : '', m.faq ? 'faq' : '',
    m.topics ? 'topics' : '', m.features ? 'features' : '', m.firstComment ? 'firstComment' : '',
  ].filter(Boolean);

  /* 2 — one targeted top-up for whatever the first answer is missing. */
  const m = gap();
  const missing = missingFields(m);
  if (missing.length) {
    const ask = [
      m.tagline ? 'one tagline of 8-60 characters under "tagline"' : '',
      m.description ? `one description of 120-260 characters under "description" (currently ${l.description ? `${l.description.length} characters, too short` : 'missing'})` : '',
      m.faq ? `exactly ${m.faq} FAQ pair(s) under "faq" as objects {"q":string,"a":string}` : '',
      m.topics ? `exactly ${m.topics} topic(s) under "topics"` : '',
      m.features ? `exactly ${m.features} feature bullet(s) under "features"` : '',
      m.firstComment ? 'one firstComment under "firstComment" (the maker comment, 20+ characters)' : '',
    ].filter(Boolean).join('; ');
    const top = await generateValidated<ListingTopUpShape>({
      what: 'listing detail top-up', maxTokens: Math.min(1400, Math.max(800, Math.round(o.maxTokens * 0.75))), attempts: 2,
      system: `${o.system}\n\nThis is a TOP-UP request for an existing listing. Return ONLY the missing fields, under these exact JSON keys: tagline, description, faq, topics, features, firstComment. Do not repeat existing content and do not rename the fields.`,
      user: `${o.user}\n\nAn earlier answer produced a listing with: name "${l.name}", ${l.tagline ? `tagline (${l.tagline.length} chars)` : 'no tagline'}, ${l.description ? `description (${l.description.length} chars${l.description.length < LISTING_MIN.description ? ', too short' : ''})` : 'no description'}, ${l.topics.length} topic(s), ${l.features.length} feature bullet(s), ${l.faq.length} FAQ pair(s) and ${l.firstComment.length >= LISTING_MIN.firstComment ? 'a usable' : 'no usable'} firstComment.\nWrite only these missing fields: ${missing.join(', ')}.\nRequirements: ${ask}.\nReturn ONLY JSON shaped exactly like {"tagline":string,"description":string,"faq":[{"q":string,"a":string}],"topics":[string],"features":[string],"firstComment":string}.`,
      generate: o.generate, parse: o.parse, norm: normListingTopUp(m),
    });
    if (top.ok && (top.value.tagline || top.value.description || top.value.faq.length || top.value.topics.length || top.value.features.length || top.value.firstComment)) {
      l = mergeListings([l, {
        name: l.name,
        tagline: l.tagline.length >= LISTING_MIN.tagline ? l.tagline : (top.value.tagline || l.tagline),
        description: bestDescription(l.description, top.value.description),
        firstComment: l.firstComment.length >= LISTING_MIN.firstComment ? l.firstComment : (top.value.firstComment || l.firstComment),
        topics: l.topics.concat(top.value.topics.filter(t => !l.topics.some(x => keyOf(x) === keyOf(t)))).slice(0, 4),
        features: l.features.concat(top.value.features.filter(t => !l.features.some(x => keyOf(x) === keyOf(t)))).slice(0, 5),
        faq: l.faq.concat(top.value.faq.filter(f => !l.faq.some(x => keyOf(x.q) === keyOf(f.q)))).slice(0, 5),
      }]);
      passes.push(l);
      notes.push(`Added the missing listing details (${missing.join(', ')}) in a targeted top-up.`);
      notes.push(...top.notes);
    } else if (!top.ok && (top.status === 429 || top.status >= 500)) {
      // A provider error during the top-up must not discard a usable listing.
      if (!(l.name.length >= 2 && l.tagline.length >= LISTING_MIN.tagline)) return top;
      notes.push('The targeted top-up request failed (provider error); showing what the AI could produce.');
    } else {
      notes.push('The targeted top-up for the missing listing details did not come back complete.');
    }
  }

  /* 3 — still incomplete: one full rewrite with the whole contract, lower temperature, bigger budget. */
  const afterTopUp = normListing(l);
  if (!afterTopUp.ok) {
    const rewrite = await generateValidated<Listing>({
      what: 'launch listing rewrite', attempts: 2, temperature: 0.2,
      maxTokens: Math.min(3200, Math.max(1800, Math.round(o.maxTokens * 1.6))),
      system: `${o.system}\n\nThis is a FULL REWRITE of a launch listing that was missing required fields. Return ONLY one complete JSON object with every field filled; do not omit or rename fields.`,
      user: `${o.user}\n\nA previous attempt was rejected for: ${afterTopUp.issues.join(' ')}\nWrite a COMPLETE launch listing from scratch. Hard requirements: ${LISTING_CONTRACT}.\nReturn ONLY JSON shaped exactly like {"name":string,"tagline":string,"description":string,"firstComment":string,"topics":[string],"features":[string],"faq":[{"q":string,"a":string}]}.`,
      generate: o.generate, parse: o.parse, norm: raw => normListing(raw, { partial: true }),
    });
    if (rewrite.ok) {
      passes.push(rewrite.value);
      notes.push('A complete rewrite added the missing details.');
      l = mergeListings(passes);
    } else if (rewrite.status === 429 || rewrite.status >= 500) {
      if (!(l.name.length >= 2 && l.tagline.length >= LISTING_MIN.tagline)) return rewrite;
      notes.push('The complete rewrite request failed (provider error); showing what the AI could produce.');
    } else {
      notes.push('The complete rewrite still fell short; showing what the AI could produce.');
    }
  }

  const final = normListing(l);
  if (final.ok) return { ok: true, value: final.value, notes: [...notes, ...final.notes], model: first.model };

  /* Usable but thin: better a real launch page with 1 feature than a 422 that loses everything. */
  if (l.name.length >= 2 && l.tagline.length >= LISTING_MIN.tagline) {
    const thin = thinFields(l).join(', ');
    return {
      ok: true, degraded: true, value: final.value, model: first.model,
      notes: [...notes, ...final.notes, `Filled what the AI could produce; some details are thin (${thin})`],
    };
  }
  return {
    ok: false, status: 422,
    message: `The AI could not produce a usable launch listing (${l.name.length >= 2 ? 'no usable tagline' : 'no product name'}). Nothing was charged. Try again; if it keeps happening, describe the product in one specific sentence.`,
  };
}

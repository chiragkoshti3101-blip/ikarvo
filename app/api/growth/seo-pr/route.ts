import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { githubToken } from '@/lib/integrations';
import { fail, readJson, str } from '@/lib/http';
import { withActorCreds } from '@/lib/byo';
export const runtime = 'nodejs';
export const maxDuration = 60;

type Page = { url: string; title: string; description: string; issues: { code: string; message: string }[] };
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Builds SEO / AI-readiness fix files and opens a reviewable PR. Never pushes to the default branch. */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const s = await withActorCreds(actor, () => githubToken());
  if (!s) return fail(401, 'Connect GitHub from Integrations → GitHub (or save a personal access token there). Ikarvo only opens a review PR; nothing is pushed to your default branch.');
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const repo = str(b.repo, 140); if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return fail(400, 'Repository must look like owner/name.');
  const fixes = new Set((Array.isArray(b.fixes) ? b.fixes : []).map(String)); if (!fixes.size) return fail(400, 'Pick at least one fix (llms, sitemap, robots, schema or meta).');
  const site = str(b.siteUrl, 300).replace(/\/+$/, '');
  if (site && !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(site)) return fail(400, 'siteUrl must be an absolute URL like https://example.com.');
  const name = str(b.brandName, 100) || repo.split('/')[1]; const summary = str(b.summary, 600);
  // Only accept real crawled pages, so the generated sitemap/llms.txt cannot contain blank or bogus URLs.
  const pages = (Array.isArray(b.pages) ? b.pages : []).map(p => (p && typeof p === 'object' ? p : {}) as Page)
    .filter(p => /^https?:\/\//i.test(str(p.url, 500)))
    .slice(0, 200).map(p => ({ url: str(p.url, 500), title: str(p.title, 200), description: str(p.description, 400), issues: (Array.isArray(p.issues) ? p.issues : []).filter(i => i && typeof i.code === 'string').map(i => ({ code: String(i.code).slice(0, 40), message: String(i.message ?? '').slice(0, 300) })) }));
  if (fixes.has('sitemap') && !pages.length) return fail(400, 'Run a site crawl first: a sitemap needs at least one crawlable page URL.');
  const gh = async (path: string, init?: RequestInit) => { const r = await fetch(`https://api.github.com${path}`, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${s.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ikarvo' } }); return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) }; };

  const info = await gh(`/repos/${repo}`); if (!info.ok) return fail(info.status, `Cannot access ${repo}: ${info.d.message ?? info.status}`);
  const base = info.d.default_branch as string;
  const hasPublic = (await gh(`/repos/${repo}/contents/public?ref=${base}`)).ok; const dir = str(b.dir, 80).replace(/^\/+|\/+$/g, '') || (hasPublic ? 'public' : '');
  if (dir.includes('..')) return fail(400, 'Invalid folder.');
  const p = (f: string) => (dir ? `${dir}/${f}` : f);
  const files: { path: string; content: string; why: string }[] = [];
  if (fixes.has('llms')) files.push({ path: p('llms.txt'), why: 'Gives AI assistants a concise, crawlable summary of the product', content: `# ${name}\n\n> ${summary || `${name}: see ${site}`}\n\n## Key pages\n${pages.slice(0, 30).map(x => `- [${x.title || x.url}](${x.url})${x.description ? `: ${x.description}` : ''}`).join('\n')}\n` });
  if (fixes.has('sitemap')) files.push({ path: p('sitemap.xml'), why: 'Lists every crawlable URL for search engines', content: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.filter(x => !x.issues.some(i => i.code === 'http' || i.code === 'noindex')).map(x => `  <url><loc>${xmlEsc(x.url)}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod></url>`).join('\n')}\n</urlset>\n` });
  if (fixes.has('robots')) files.push({ path: p('robots.txt'), why: 'Allows search and AI crawlers and points them at the sitemap', content: `User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n` });
  const schema = { '@context': 'https://schema.org', '@graph': [{ '@type': 'Organization', name, url: site }, { '@type': 'WebSite', name, url: site }, { '@type': 'SoftwareApplication', name, applicationCategory: 'BusinessApplication', description: summary, url: site }] };
  if (fixes.has('schema')) files.push({ path: p('schema/organization.jsonld'), why: 'Structured data for rich results and AI entity understanding', content: JSON.stringify(schema, null, 2) + '\n' });
  if (fixes.has('meta')) {
    const bad = pages.filter(x => x.issues.some(i => /title|desc|h1|og-image|canonical/.test(i.code)));
    files.push({ path: 'SEO-FIXES.md', why: 'Per-page metadata fixes that need a human/template change', content: `# SEO fixes for ${site}\n\nGenerated by Ikarvo from a crawl of ${pages.length} pages. Templates differ per framework, so these are listed for review rather than auto-edited.\n\n## Add structured data\nPaste into your root layout <head>:\n\n\`\`\`html\n<script type="application/ld+json">${JSON.stringify(schema)}</script>\n\`\`\`\n\n## Page-level issues\n${bad.map(x => `### ${x.url}\n- Current title: ${x.title || '(none)'}\n- Current description: ${x.description || '(none)'}\n${x.issues.filter(i => /title|desc|h1|og-image|canonical/.test(i.code)).map(i => `- [ ] ${i.message}`).join('\n')}`).join('\n\n') || 'No metadata issues found.'}\n` });
  }
  const ref = await gh(`/repos/${repo}/git/ref/heads/${base}`); if (!ref.ok) return fail(502, 'Could not read the default branch.');
  const branch = `ikarvo/seo-fixes-${Date.now().toString(36)}`;
  const nb = await gh(`/repos/${repo}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: ref.d.object.sha }) }); if (!nb.ok) return fail(nb.status, `Could not create branch: ${nb.d.message}`);
  for (const file of files) {
    const ex = await gh(`/repos/${repo}/contents/${file.path}?ref=${branch}`);
    const put = await gh(`/repos/${repo}/contents/${file.path}`, { method: 'PUT', body: JSON.stringify({ message: `seo: ${ex.ok ? 'update' : 'add'} ${file.path}`, branch, content: Buffer.from(file.content).toString('base64'), ...(ex.ok ? { sha: ex.d.sha } : {}) }) });
    if (!put.ok) return fail(put.status, `Could not write ${file.path}: ${put.d.message}`);
  }
  const pr = await gh(`/repos/${repo}/pulls`, { method: 'POST', body: JSON.stringify({ title: `SEO & AI-readiness fixes (${files.length} files)`, head: branch, base, body: `Opened by Ikarvo for review. Nothing was merged.\n\n${files.map(x => `- \`${x.path}\`: ${x.why}`).join('\n')}\n\nCheck existing robots.txt/sitemap generators before merging (frameworks like Next.js may generate these at build time).` }) });
  if (!pr.ok) return fail(pr.status, `Could not open PR: ${pr.d.message}`);
  return NextResponse.json({ url: pr.d.html_url, number: pr.d.number, files: files.map(x => x.path), branch });
}

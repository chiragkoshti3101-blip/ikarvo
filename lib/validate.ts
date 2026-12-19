import type { AppFile, Kind } from '@/lib/appfiles';

/** Deterministic post-build validation. Honest checks only: structure, wiring, imports — not a compile. */
export type Check = { name: string; ok: boolean; detail: string };
export type Validation = { ok: boolean; checks: Check[] };

const REQUIRED: Record<Kind, string[]> = {
  landing: ['index.html', 'styles.css'],
  site: ['index.html', 'styles.css'],
  web: ['package.json', 'app/layout.tsx', 'app/page.tsx', 'app/globals.css', 'preview.html'],
  mobile: ['package.json', 'app.json', 'App.js'],
};
const MOBILE_OK = new Set(['react', 'react-native', 'expo-status-bar']);

export function validateFiles(kind: Kind, files: AppFile[]): Validation {
  const checks: Check[] = [];
  const paths = new Set(files.map(f => f.path));
  const byPath = new Map(files.map(f => [f.path, f.content]));

  const missing = REQUIRED[kind].filter(p => !paths.has(p));
  checks.push({ name: 'Required files', ok: !missing.length, detail: missing.length ? `missing ${missing.join(', ')}` : `${files.length} files, all required present` });

  const empty = files.filter(f => f.content.trim().length < 40).map(f => f.path);
  checks.push({ name: 'No empty/stub files', ok: !empty.length, detail: empty.length ? `stub: ${empty.join(', ')}` : 'every file has real content' });

  const badJson: string[] = [];
  for (const f of files) if (f.path.endsWith('.json')) { try { JSON.parse(f.content); } catch { badJson.push(f.path); } }
  checks.push({ name: 'JSON files parse', ok: !badJson.length, detail: badJson.length ? `invalid: ${badJson.join(', ')}` : 'all JSON valid' });

  if (kind === 'landing' || kind === 'site') {
    const html = byPath.get('index.html') ?? '';
    const bits = [['doctype', /<!doctype html/i], ['title', /<title>[^<]{3,}<\/title>/i], ['viewport', /name=["']viewport["']/i], ['stylesheet link', /styles\.css/]] as const;
    const lacking = bits.filter(([, re]) => !re.test(html)).map(([n]) => n);
    checks.push({ name: 'Page shell', ok: !lacking.length, detail: lacking.length ? `index.html lacks ${lacking.join(', ')}` : 'doctype, title, viewport, stylesheet wired' });
    const broken: string[] = [];
    for (const f of files) if (f.path.endsWith('.html'))
      for (const m of f.content.matchAll(/href="([^"#:?]+\.html)"/gi)) if (!paths.has(m[1])) broken.push(`${f.path} → ${m[1]}`);
    checks.push({ name: 'Internal links resolve', ok: !broken.length, detail: broken.length ? broken.slice(0, 4).join('; ') : 'no links to missing pages' });
  }

  if (kind === 'web') {
    const unresolved: string[] = [];
    for (const f of files) if (/\.(tsx|ts)$/.test(f.path))
      for (const m of f.content.matchAll(/from\s+['"](@\/[^'"]+|\.[^'"]+)['"]/g)) {
        const spec = m[1];
        const base = spec.startsWith('@/') ? spec.slice(2)
          : (f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) + '/' : '') + spec;
        const norm = base.split('/').reduce<string[]>((a, s) => s === '..' ? a.slice(0, -1) : s === '.' ? a : [...a, s], []).join('/');
        if (![norm, `${norm}.tsx`, `${norm}.ts`, `${norm}/index.tsx`, `${norm}.css`].some(p => paths.has(p))) unresolved.push(`${f.path} → ${spec}`);
      }
    checks.push({ name: 'Local imports resolve', ok: !unresolved.length, detail: unresolved.length ? unresolved.slice(0, 4).join('; ') : 'all @/ and relative imports exist' });
    const page = byPath.get('app/page.tsx') ?? '';
    checks.push({ name: 'Main screen is real', ok: /export default/.test(page) && page.length > 600, detail: `app/page.tsx ${page.length} chars` });
  }

  if (kind === 'mobile') {
    const app = byPath.get('App.js') ?? '';
    const imports = [...app.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
    const bad = imports.filter(i => !MOBILE_OK.has(i));
    checks.push({ name: 'Mobile imports allowed', ok: !bad.length, detail: bad.length ? `not previewable: ${bad.join(', ')}` : 'react / react-native / expo-status-bar only' });
    checks.push({ name: 'App component exported', ok: /export default/.test(app) && app.length > 600, detail: `App.js ${app.length} chars` });
  }

  const unbalanced = files.filter(f => /\.(tsx|ts|js|jsx|css)$/.test(f.path)).filter(f => {
    const c = f.content.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|\/\/.*|\/\*[\s\S]*?\*\//g, '');
    return Math.abs((c.match(/{/g) ?? []).length - (c.match(/}/g) ?? []).length) > 0;
  }).map(f => f.path);
  checks.push({ name: 'Braces balanced', ok: !unbalanced.length, detail: unbalanced.length ? `unbalanced: ${unbalanced.join(', ')}` : 'no truncated code files detected' });

  return { ok: checks.every(c => c.ok), checks };
}

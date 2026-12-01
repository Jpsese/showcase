import fs from 'node:fs';
import path from 'node:path';
import type { Workspace } from '../config.js';
import { resolvePlaywright } from '../playwright/env.js';
import { listTests, type DiscoveredTest } from '../playwright/tests.js';
import { readJSONIfExists, writeJSON } from '../util.js';
import { listProjectFiles, SOURCE_EXT } from './files.js';

export interface FileEntry {
  mtimeMs: number;
  size: number;
  components: string[];
  strings: string[];
  routePaths: string[];
}

export interface Route {
  path: string;
  file: string;
  kind: 'next-app' | 'next-pages' | 'router' | 'sveltekit';
}

export interface ProjectIndex {
  version: 1;
  generatedAt: string;
  frameworks: string[];
  primaryFramework: string | null;
  scripts: Record<string, string>;
  playwright: { source: 'project' | 'bundled'; version: string; config: string | null };
  routes: Route[];
  components: { name: string; file: string }[];
  tests: DiscoveredTest[];
  testListingError: string | null;
  files: Record<string, FileEntry>;
}

const UI_EXT = /\.(tsx|jsx|vue|svelte|astro|html|js|ts)$/;
const FRAMEWORKS: [string, string][] = [
  ['next', 'nextjs'], ['@remix-run/react', 'remix'], ['@sveltejs/kit', 'sveltekit'], ['nuxt', 'nuxt'], ['astro', 'astro'],
  ['@angular/core', 'angular'], ['vue', 'vue'], ['svelte', 'svelte'], ['solid-js', 'solid'],
  ['react-router-dom', 'react-router'], ['react-router', 'react-router'], ['@tanstack/react-router', 'tanstack-router'],
  ['react', 'react'], ['vite', 'vite'],
];

export const indexFile = (ws: Workspace) => path.join(ws.dir, 'index.json');

export function loadIndex(ws: Workspace): ProjectIndex | undefined {
  return readJSONIfExists<ProjectIndex>(indexFile(ws));
}

export function detectFrameworks(root: string) {
  const pkg = readJSONIfExists<any>(path.join(root, 'package.json')) ?? {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const frameworks = [...new Set(FRAMEWORKS.filter(([dep]) => dep in deps).map(([, name]) => name))];
  return { frameworks, primary: frameworks[0] ?? null, scripts: (pkg.scripts ?? {}) as Record<string, string> };
}

function nextRoute(file: string): Route | null {
  const app = file.match(/(?:^|\/)(?:src\/)?app\/(.*?)\/?page\.(?:tsx|jsx|ts|js|mdx)$/);
  if (app) {
    const segs = app[1].split('/').filter(s => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
    return { path: '/' + segs.join('/'), file, kind: 'next-app' };
  }
  const pages = file.match(/(?:^|\/)(?:src\/)?pages\/(.+)\.(?:tsx|jsx|ts|js)$/);
  if (pages && !/^(api\/|_app|_document|_error)/.test(pages[1])) {
    const p = pages[1].replace(/(^|\/)index$/, '');
    return { path: '/' + p, file, kind: 'next-pages' };
  }
  const kit = file.match(/(?:^|\/)src\/routes\/(.*?)\/?\+page\.svelte$/);
  if (kit) return { path: '/' + kit[1].split('/').filter(s => s && !/^\(.*\)$/.test(s)).join('/'), file, kind: 'sveltekit' };
  return null;
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

function scanFile(content: string, file: string): Omit<FileEntry, 'mtimeMs' | 'size'> {
  const components: string[] = [];
  if (/\.(tsx|jsx)$/.test(file)) {
    for (const m of content.matchAll(/export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Z]\w*)/g)) components.push(m[1]);
    for (const m of content.matchAll(/export\s+(?:const|let)\s+([A-Z]\w*)\s*[:=]/g)) components.push(m[1]);
    for (const m of content.matchAll(/^(?:const|function)\s+([A-Z]\w*)\s*(?:=\s*\(|\()/gm)) components.push(m[1]);
  } else if (/\.(vue|svelte)$/.test(file)) {
    components.push(path.basename(file).replace(/\.\w+$/, ''));
  }
  const strings: string[] = [];
  if (UI_EXT.test(file)) {
    for (const m of content.matchAll(/>\s*([A-Za-z][^<>{}\n`$]{1,60}?)\s*</g)) strings.push(m[1].trim());
    for (const m of content.matchAll(/\b(?:aria-label|placeholder|title|label|alt|data-testid|data-test|data-cy)=["']([^"'{}]{2,60})["']/g)) strings.push(m[1].trim());
    for (const m of content.matchAll(/getBy(?:Role|Label|Text|Placeholder|TestId)\([^)]*?['"]([^'"]{2,60})['"]/g)) strings.push(m[1].trim());
  }
  const routePaths: string[] = [];
  for (const m of content.matchAll(/<Route[^>]*\bpath=["']([^"']+)["']/g)) routePaths.push(m[1]);
  for (const m of content.matchAll(/\bpath:\s*["'`](\/[^"'`]*|[a-z][\w-]*(?:\/[\w:-]*)*)["'`]/g)) routePaths.push(m[1]);
  for (const m of content.matchAll(/href=["']#?(\/[\w\-/]*)["']/g)) routePaths.push(m[1]);
  return { components: uniq(components).slice(0, 30), strings: uniq(strings).slice(0, 60), routePaths: uniq(routePaths).slice(0, 30) };
}

export async function analyze(ws: Workspace, opts: { withTests?: boolean } = {}): Promise<ProjectIndex> {
  const previous = loadIndex(ws);
  const { frameworks, primary, scripts } = detectFrameworks(ws.root);
  const all = listProjectFiles(ws.root);
  const files: Record<string, FileEntry> = {};
  const routes: Route[] = [];
  for (const rel of all) {
    const isSource = SOURCE_EXT.test(rel) || rel.endsWith('.html');
    const route = nextRoute(rel);
    if (route) routes.push(route);
    if (!isSource) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(path.join(ws.root, rel));
    } catch {
      continue;
    }
    if (stat.size > 300_000) continue;
    const cached = previous?.files[rel];
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      files[rel] = cached;
      continue;
    }
    const content = fs.readFileSync(path.join(ws.root, rel), 'utf8');
    if (content.length > 2000 && content.split('\n').length < 5) continue;
    files[rel] = { mtimeMs: stat.mtimeMs, size: stat.size, ...scanFile(content, rel) };
  }
  for (const [file, entry] of Object.entries(files)) {
    for (const p of entry.routePaths) if (!routes.some(r => r.path === p)) routes.push({ path: p.startsWith('/') ? p : '/' + p, file, kind: 'router' });
  }

  const env = resolvePlaywright(ws);
  let tests: DiscoveredTest[] = previous?.tests ?? [];
  let testListingError: string | null = null;
  if (opts.withTests !== false) {
    const listing = await listTests(ws, env);
    if (listing.tests.length || !listing.error) tests = listing.tests;
    testListingError = env.configFile ? listing.error : null;
    if (listing.error && !listing.tests.length) tests = regexTests(ws.root, Object.keys(files));
  }

  const index: ProjectIndex = {
    version: 1,
    generatedAt: new Date().toISOString(),
    frameworks,
    primaryFramework: primary,
    scripts,
    playwright: { source: env.source, version: env.version, config: env.configFile ? path.relative(ws.root, env.configFile) : null },
    routes: routes.sort((a, b) => a.path.localeCompare(b.path)),
    components: Object.entries(files).flatMap(([file, e]) => e.components.map(name => ({ name, file }))),
    tests,
    testListingError,
    files,
  };
  writeJSON(indexFile(ws), index);
  return index;
}

function regexTests(root: string, files: string[]): DiscoveredTest[] {
  const out: DiscoveredTest[] = [];
  for (const file of files.filter(f => /\.(spec|test|e2e)\.[cm]?[jt]sx?$/.test(f))) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const m = line.match(/\btest(?:\.only)?\(\s*(['"`])(.+?)\1/);
      if (m) out.push({ title: m[2], fullTitle: m[2], file, line: i + 1, projects: [] });
    });
  }
  return out;
}

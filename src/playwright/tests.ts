import fs from 'node:fs';
import path from 'node:path';
import type { Workspace } from '../config.js';
import { run } from '../util.js';
import type { PlaywrightEnv } from './env.js';

export interface DiscoveredTest {
  title: string;
  fullTitle: string;
  /** Path relative to the workspace root. */
  file: string;
  line: number;
  projects: string[];
}

export interface TestListing {
  tests: DiscoveredTest[];
  projects: string[];
  error: string | null;
}

export async function listTests(ws: Workspace, env: PlaywrightEnv): Promise<TestListing> {
  if (!env.configFile) return { tests: [], projects: [], error: 'No Playwright config found' };
  const cwd = path.dirname(env.configFile);
  const res = await run(process.execPath, [env.cli, 'test', '--list', '--reporter=json', '--config', env.configFile], {
    cwd,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  const start = res.stdout.indexOf('{');
  if (start < 0) return { tests: [], projects: [], error: (res.stderr || res.stdout).trim().slice(0, 2000) };
  let json: any;
  try {
    json = JSON.parse(res.stdout.slice(start));
  } catch {
    return { tests: [], projects: [], error: 'Could not parse Playwright test listing' };
  }
  const rootDir: string = json.config?.rootDir ?? cwd;
  const tests: DiscoveredTest[] = [];
  const visit = (suite: any, parents: string[]) => {
    const titles = suite.line ? [...parents, suite.title] : parents;
    for (const spec of suite.specs ?? []) {
      tests.push({
        title: spec.title,
        fullTitle: [...titles, spec.title].join(' › '),
        file: path.relative(ws.root, path.resolve(rootDir, spec.file)),
        line: spec.line,
        projects: [...new Set<string>((spec.tests ?? []).map((t: any) => t.projectName).filter(Boolean))],
      });
    }
    for (const child of suite.suites ?? []) visit(child, titles);
  };
  for (const suite of json.suites ?? []) visit(suite, []);
  const projects = (json.config?.projects ?? []).map((p: any) => p.name).filter(Boolean);
  const errors = (json.errors ?? []).map((e: any) => e.message).filter(Boolean);
  return { tests, projects, error: errors.length && !tests.length ? errors.join('\n').slice(0, 2000) : null };
}

/** Picks the project to record with: explicit config > a Chromium-ish project > first non-setup project. */
export function pickProject(candidates: string[], preferred: string | null): string | null {
  if (!candidates.length) return null;
  if (preferred && candidates.includes(preferred)) return preferred;
  const real = candidates.filter(p => !/setup|teardown|cleanup/i.test(p));
  return real.find(p => /chrom|desktop|default/i.test(p)) ?? real[0] ?? candidates[0];
}

export function matchTests(tests: DiscoveredTest[], query: string): DiscoveredTest[] {
  const loc = query.match(/^(.+?):(\d+)$/);
  if (loc) {
    const [, file, line] = loc;
    const hit = tests.filter(t => t.file.endsWith(file.replace(/^\.\//, '')) && t.line === +line);
    if (hit.length) return hit;
  }
  const q = query.toLowerCase().trim();
  const exact = tests.filter(t => t.title.toLowerCase() === q || t.fullTitle.toLowerCase() === q);
  if (exact.length) return exact;
  const contains = tests.filter(t => t.fullTitle.toLowerCase().includes(q));
  if (contains.length) return contains;
  const words = q.split(/\W+/).filter(w => w.length > 2);
  const scored = tests
    .map(t => ({ t, score: words.filter(w => t.fullTitle.toLowerCase().includes(w)).length / Math.max(1, words.length) }))
    .filter(s => s.score >= 0.6)
    .sort((a, b) => b.score - a.score);
  return scored.map(s => s.t);
}

/** Pulls the source of a single test (from its declaration line to its closing brace). */
export function extractTestSource(root: string, test: { file: string; line: number }): string {
  const abs = path.join(root, test.file);
  if (!fs.existsSync(abs)) return '';
  const lines = fs.readFileSync(abs, 'utf8').split('\n');
  const start = Math.max(0, test.line - 1);
  let depth = 0;
  let seen = false;
  const out: string[] = [];
  for (let i = start; i < lines.length && out.length < 400; i++) {
    out.push(lines[i]);
    for (const ch of lines[i]) {
      if (ch === '{') {
        depth++;
        seen = true;
      } else if (ch === '}') depth--;
    }
    if (seen && depth <= 0) break;
  }
  return out.join('\n');
}

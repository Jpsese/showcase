import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Workspace } from '../config.js';
import { readJSONIfExists, relPath, run, writeJSON } from '../util.js';
import { ensureBundledLink, type PlaywrightEnv } from './env.js';
import { PLAN_SPEC } from './plan-spec.js';

export type RecordTarget =
  | { type: 'test'; file: string; line: number; project: string | null }
  | { type: 'plan'; plan: unknown; project: string | null };

export interface RecordResult {
  ok: boolean;
  passed: number;
  failed: number;
  errors: string[];
  runDir: string;
}

const PRELOAD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'instrument', 'preload.cjs');

function wrapperSource(userConfig: string, ext: 'ts' | 'mjs') {
  const importPath = './' + path.basename(userConfig);
  return `// Temporary Showcase recording config. Safe to delete.
import base from ${JSON.stringify(importPath)};
const o = JSON.parse(process.env.SHOWCASE_OVERRIDES${ext === 'ts' ? ' as string' : ''});
const cfg${ext === 'ts' ? ': any' : ''} = base && (base${ext === 'ts' ? ' as any' : ''}).default ? (base${ext === 'ts' ? ' as any' : ''}).default : base;

function useOf(u${ext === 'ts' ? ': any' : ''}) {
  const next = { ...(u || {}), trace: 'off', screenshot: 'off' };
  if (!next.actionTimeout) next.actionTimeout = o.actionTimeout;
  if (!next.navigationTimeout) next.navigationTimeout = o.navigationTimeout;
  const viewport = u && u.viewport !== undefined ? u.viewport : o.viewport;
  if (!next.viewport && next.viewport !== null) next.viewport = o.viewport;
  if (o.deviceScaleFactor && !(u && u.isMobile)) next.deviceScaleFactor = o.deviceScaleFactor;
  next.video = o.screencast ? 'off' : { mode: 'on', size: viewport || o.viewport };
  if (o.headed) next.headless = false;
  if (o.baseURL && !next.baseURL) next.baseURL = o.baseURL;
  return next;
}
const server = (w${ext === 'ts' ? ': any' : ''}) => w && { ...w, env: { ...(w.env || {}), NODE_OPTIONS: o.originalNodeOptions } };
const planDir = o.plan ? { testDir: o.plan.dir, testMatch: o.plan.match, testIgnore: [] } : {};
const projects = cfg.projects && cfg.projects.map((p${ext === 'ts' ? ': any' : ''}) =>
  p.name === o.project ? { ...p, ...planDir, use: useOf({ ...(cfg.use || {}), ...(p.use || {}) }) } : p);

export default {
  ...cfg,
  ...(projects ? { projects } : planDir),
  use: useOf(cfg.use),
  webServer: Array.isArray(cfg.webServer) ? cfg.webServer.map(server) : server(cfg.webServer),
  outputDir: o.outputDir,
  reporter: [['list'], ['json', { outputFile: o.reportFile }]],
  retries: 0,
  workers: 1,
  fullyParallel: false,
  repeatEach: 1,
  forbidOnly: false,
  // Pacing slows tests down, so give them more room, but keep failures fast via actionTimeout.
  timeout: Math.max((cfg.timeout || 30000) * 3, 180000),
};
`;
}

function standaloneConfig() {
  return `// Showcase recording config for projects without their own Playwright config.
const o = JSON.parse(process.env.SHOWCASE_OVERRIDES);
export default {
  testDir: o.plan ? o.plan.dir : o.root,
  testMatch: o.plan ? o.plan.match : undefined,
  outputDir: o.outputDir,
  reporter: [['list'], ['json', { outputFile: o.reportFile }]],
  retries: 0,
  workers: 1,
  timeout: 300000,
  use: {
    baseURL: o.baseURL || undefined,
    viewport: o.viewport,
    deviceScaleFactor: o.deviceScaleFactor,
    headless: !o.headed,
    actionTimeout: o.actionTimeout,
    navigationTimeout: o.navigationTimeout,
    video: o.screencast ? 'off' : { mode: 'on', size: o.viewport },
  },
  webServer: o.startCommand && o.baseURL
    ? { command: o.startCommand, url: o.baseURL, cwd: o.root, reuseExistingServer: true, timeout: 180000, env: { NODE_OPTIONS: o.originalNodeOptions } }
    : undefined,
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
};
`;
}

export async function record(ws: Workspace, env: PlaywrightEnv, target: RecordTarget, dir: string, opts: { headed?: boolean } = {}): Promise<RecordResult> {
  fs.mkdirSync(dir, { recursive: true });
  const outputDir = path.join(dir, 'pw-output');
  const reportFile = path.join(dir, 'report.json');
  const runId = path.basename(dir);
  const cfg = ws.config;

  let plan: { dir: string; match: string } | null = null;
  if (target.type === 'plan') {
    ensureBundledLink(ws, env);
    writeJSON(path.join(dir, 'plan.json'), target.plan);
    fs.writeFileSync(path.join(dir, 'plan.spec.ts'), PLAN_SPEC);
    plan = { dir, match: 'plan.spec.ts' };
  }

  let configFile: string;
  let cleanup: string | null = null;
  if (env.configFile) {
    removeStaleWrappers(path.dirname(env.configFile));
    const ext = /\.(ts|mts|cts)$/.test(env.configFile) ? 'ts' : 'mjs';
    configFile = path.join(path.dirname(env.configFile), `.showcase-${runId}.config.${ext}`);
    fs.writeFileSync(configFile, wrapperSource(env.configFile, ext));
    cleanup = configFile;
  } else {
    configFile = path.join(dir, 'playwright.config.mjs');
    fs.writeFileSync(configFile, standaloneConfig());
  }

  const originalNodeOptions = process.env.NODE_OPTIONS ?? '';
  const allowedOrigins = new Set<string>();
  for (const h of [cfg.baseURL, ...cfg.allowedHosts]) {
    if (!h) continue;
    try {
      allowedOrigins.add(new URL(h.includes('://') ? h : `https://${h}`).origin);
    } catch {}
  }
  const overrides = {
    root: ws.root,
    outputDir,
    reportFile,
    viewport: cfg.viewport,
    deviceScaleFactor: cfg.deviceScaleFactor,
    screencast: env.hasScreencast,
    headed: !!opts.headed,
    baseURL: cfg.baseURL,
    startCommand: cfg.startCommand,
    project: target.project,
    plan,
    actionTimeout: 15000,
    navigationTimeout: 30000,
    originalNodeOptions,
  };

  const cwd = path.dirname(env.configFile ?? configFile);
  const args = [env.cli, 'test', '--config', configFile];
  if (target.project) args.push(`--project=${target.project}`);
  if (target.type === 'test') args.push(`${relPath(cwd, path.join(ws.root, target.file)).replace(/\\/g, '/')}:${target.line}`);

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: `${originalNodeOptions} --require ${JSON.stringify(PRELOAD)}`.trim(),
    SHOWCASE_RUN_DIR: dir,
    SHOWCASE_OVERRIDES: JSON.stringify(overrides),
    SHOWCASE_PACE_BEFORE: String(cfg.pace.beforeActionMs),
    SHOWCASE_PACE_AFTER: String(cfg.pace.afterActionMs),
    SHOWCASE_TYPING: cfg.pace.typing ? '1' : '0',
    SHOWCASE_CURSOR: process.env.SHOWCASE_CURSOR ?? (cfg.cursor ? '1' : '0'),
    SHOWCASE_SCREENCAST: env.hasScreencast ? '1' : '0',
    SHOWCASE_DPR: String(cfg.deviceScaleFactor),
    SHOWCASE_ALLOWED_ORIGINS: JSON.stringify([...allowedOrigins]),
    FORCE_COLOR: process.stdout.isTTY ? '1' : '0',
  };
  if (plan) childEnv.SHOWCASE_PLAN_FILE = path.join(dir, 'plan.json');

  const onSignal = () => {
    if (cleanup) fs.rmSync(cleanup, { force: true });
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  try {
    await run(process.execPath, args, { cwd, env: childEnv, capture: true, tee: true });
  } finally {
    process.off('SIGINT', onSignal);
    if (cleanup) fs.rmSync(cleanup, { force: true });
  }

  const report = readJSONIfExists<any>(reportFile);
  const errors: string[] = [];
  let passed = 0;
  let failed = 0;
  if (!report) errors.push('Playwright did not produce a report. See the output above.');
  else {
    passed = report.stats?.expected ?? 0;
    failed = (report.stats?.unexpected ?? 0) + (report.stats?.flaky ?? 0);
    for (const e of report.errors ?? []) errors.push(stripAnsi(e.message ?? String(e)));
    const visit = (suite: any) => {
      for (const spec of suite.specs ?? [])
        for (const t of spec.tests ?? [])
          for (const r of t.results ?? []) for (const e of r.errors ?? []) errors.push(stripAnsi(e.message ?? ''));
      for (const s of suite.suites ?? []) visit(s);
    };
    for (const s of report.suites ?? []) visit(s);
    if (!passed && !failed && !errors.length) errors.push('No test matched. Check the test title/location.');
  }
  return { ok: passed > 0 && failed === 0 && !errors.length, passed, failed, errors, runDir: dir };
}

function removeStaleWrappers(dir: string) {
  for (const f of fs.readdirSync(dir)) if (/^\.showcase-[\w-]+\.config\.(ts|mjs)$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
}

export const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

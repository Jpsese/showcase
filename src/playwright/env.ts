import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Workspace } from '../config.js';

export interface PlaywrightEnv {
  source: 'project' | 'bundled';
  /** Directory of the package providing the test runner (@playwright/test or playwright). */
  packageDir: string;
  cli: string;
  version: string;
  hasScreencast: boolean;
  /** Absolute path to the project's Playwright config, if any. */
  configFile: string | null;
}

const CONFIG_NAMES = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map(ext => `playwright.config.${ext}`);

export function findPlaywrightConfig(root: string, override?: string | null): string | null {
  if (override) {
    const abs = path.resolve(root, override);
    return fs.existsSync(abs) ? abs : null;
  }
  for (const dir of [root, path.join(root, 'e2e'), path.join(root, 'tests'), path.join(root, 'test')]) {
    for (const name of CONFIG_NAMES) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

function tryResolve(req: NodeJS.Require, id: string) {
  try {
    return path.dirname(req.resolve(`${id}/package.json`));
  } catch {
    return null;
  }
}

export function bundledPlaywrightDir() {
  const req = createRequire(fileURLToPath(import.meta.url));
  const dir = tryResolve(req, '@playwright/test');
  if (!dir) throw new Error('Bundled @playwright/test is missing. Reinstall showcase.');
  return dir;
}

export function resolvePlaywright(ws: Workspace): PlaywrightEnv {
  const projectReq = createRequire(path.join(ws.root, 'package.json'));
  const projectDir = tryResolve(projectReq, '@playwright/test') ?? tryResolve(projectReq, 'playwright');
  const packageDir = projectDir ?? bundledPlaywrightDir();
  const pkgReq = createRequire(path.join(packageDir, 'package.json'));
  const coreDir = tryResolve(pkgReq, 'playwright-core');
  const version = coreDir ? JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8')).version : 'unknown';
  let hasScreencast = false;
  if (coreDir) {
    const types = path.join(coreDir, 'types', 'types.d.ts');
    hasScreencast = fs.existsSync(types) && fs.readFileSync(types, 'utf8').includes('screencast: Screencast;');
  }
  if (process.env.SHOWCASE_RECORDER === 'video') hasScreencast = false;
  return {
    source: projectDir ? 'project' : 'bundled',
    packageDir,
    cli: path.join(packageDir, 'cli.js'),
    version,
    hasScreencast,
    configFile: projectDir ? findPlaywrightConfig(ws.root, ws.config.playwrightConfig) : null,
  };
}

/**
 * Generated specs live under .showcase/, so `import '@playwright/test'` must resolve from there.
 * For projects without Playwright we link the bundled copy into .showcase/node_modules.
 */
export function ensureBundledLink(ws: Workspace, env: PlaywrightEnv) {
  if (env.source !== 'bundled') return;
  const linkDir = path.join(ws.dir, 'node_modules', '@playwright');
  const link = path.join(linkDir, 'test');
  fs.mkdirSync(linkDir, { recursive: true });
  try {
    if (fs.realpathSync(link) === fs.realpathSync(env.packageDir)) return;
    fs.rmSync(link, { recursive: true, force: true });
  } catch {}
  fs.symlinkSync(env.packageDir, link, 'dir');
}

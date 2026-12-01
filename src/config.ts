import fs from 'node:fs';
import path from 'node:path';
import { readJSONIfExists, UserError, writeJSON } from './util.js';

export interface ShowcaseConfig {
  baseURL: string | null;
  /** Used only when the project has no Playwright config with a webServer. */
  startCommand: string | null;
  playwrightConfig: string | null;
  project: string | null;
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  pace: { beforeActionMs: number; afterActionMs: number; typing: boolean };
  cursor: boolean;
  video: { maxWidth: number; fps: number; title: boolean };
  zoom: { enabled: boolean; minScale: number; maxScale: number; transition: number };
  captions: { enabled: boolean; fontSize: number | null };
  ai: {
    /** auto: API key if set, else Bedrock (from env or your Claude Code settings). */
    provider: 'auto' | 'anthropic' | 'bedrock';
    model: string;
    awsProfile: string | null;
    awsRegion: string | null;
  };
  /** Extra hosts (besides baseURL's) that AI plans may navigate to. */
  allowedHosts: string[];
}

export const DEFAULT_CONFIG: ShowcaseConfig = {
  baseURL: null,
  startCommand: null,
  playwrightConfig: null,
  project: null,
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
  pace: { beforeActionMs: 350, afterActionMs: 700, typing: true },
  cursor: true,
  video: { maxWidth: 1920, fps: 30, title: true },
  zoom: { enabled: true, minScale: 1.25, maxScale: 1.8, transition: 0.6 },
  captions: { enabled: true, fontSize: null },
  ai: { provider: 'auto', model: 'claude-opus-5-5', awsProfile: null, awsRegion: null },
  allowedHosts: [],
};

export interface Workspace {
  root: string;
  dir: string;
  config: ShowcaseConfig;
}

export function findRoot(start = process.cwd()): string | undefined {
  let dir = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(dir, '.showcase', 'config.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function merge<T>(base: T, override: unknown): T {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return (override ?? base) as T;
  const out: any = { ...base };
  for (const [k, v] of Object.entries(override)) {
    const b = (base as any)?.[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' ? merge(b, v) : v;
  }
  return out;
}

export function loadWorkspace(start = process.cwd()): Workspace {
  const root = findRoot(start);
  if (!root) throw new UserError('No Showcase project found. Run `showcase init` in your project first.');
  const dir = path.join(root, '.showcase');
  const raw = readJSONIfExists<Partial<ShowcaseConfig>>(path.join(dir, 'config.json')) ?? {};
  return { root, dir, config: merge(DEFAULT_CONFIG, raw) };
}

export function saveConfig(dir: string, config: Partial<ShowcaseConfig>) {
  writeJSON(path.join(dir, 'config.json'), config);
}

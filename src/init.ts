import fs from 'node:fs';
import path from 'node:path';
import { detectFrameworks } from './analyze/index.js';
import { findPlaywrightConfig } from './playwright/env.js';

const DEV_PORTS: [RegExp, number][] = [
  [/\bnext\b/, 3000],
  [/\bvite\b|\bsvelte-kit\b|\bsveltekit\b/, 5173],
  [/\bastro\b/, 4321],
  [/\bng serve\b|\bangular\b/, 4200],
  [/\bnuxt\b|\breact-scripts\b|\bremix\b/, 3000],
];

export function packageManager(root: string) {
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(root, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(root, 'bun.lockb')) || fs.existsSync(path.join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

export interface Detection {
  frameworks: string[];
  playwrightConfig: string | null;
  baseURL: string | null;
  hasWebServer: boolean;
  startCommand: string | null;
}

export function detectProject(root: string): Detection {
  const { frameworks, scripts } = detectFrameworks(root);
  const configFile = findPlaywrightConfig(root);
  const configText = configFile ? fs.readFileSync(configFile, 'utf8') : '';
  const baseFromConfig = configText.match(/baseURL\s*:\s*['"`]([^'"`$]+)['"`]/)?.[1] ?? null;
  const hasWebServer = /webServer\s*:/.test(configText);

  const pm = packageManager(root);
  const devScript = scripts.dev ? 'dev' : scripts.start ? 'start' : null;
  const startCommand = devScript ? (pm === 'npm' ? `npm run ${devScript}` : `${pm} ${devScript}`) : null;
  let baseURL = baseFromConfig;
  if (!baseURL && devScript) {
    const script = scripts[devScript];
    const explicitPort = script.match(/(?:--port|-p)\s*=?\s*(\d{2,5})/)?.[1];
    const port = explicitPort ? +explicitPort : DEV_PORTS.find(([re]) => re.test(script))?.[1] ?? 3000;
    baseURL = `http://localhost:${port}`;
  }
  return {
    frameworks,
    playwrightConfig: configFile ? path.relative(root, configFile) : null,
    baseURL,
    hasWebServer,
    startCommand: hasWebServer ? null : startCommand,
  };
}

export const GITIGNORE = `# Recordings and renders are large and machine-specific.
demos/*/runs/
demos/*/exports/
index.json
node_modules/
`;

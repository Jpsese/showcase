import { spawn, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import pc from 'picocolors';

export const log = {
  info: (msg: string) => console.log(msg),
  step: (msg: string) => console.log(pc.cyan('›') + ' ' + msg),
  ok: (msg: string) => console.log(pc.green('✓') + ' ' + msg),
  warn: (msg: string) => console.log(pc.yellow('!') + ' ' + msg),
  error: (msg: string) => console.error(pc.red('✗') + ' ' + msg),
  dim: (msg: string) => console.log(pc.dim(msg)),
};

export class UserError extends Error {}

export function readJSON<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function readJSONIfExists<T>(file: string): T | undefined {
  return fs.existsSync(file) ? readJSON<T>(file) : undefined;
}

export function writeJSON(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

export function readJSONL<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line) as T];
      } catch {
        return [];
      }
    });
}

export function slugify(text: string, max = 48) {
  return (
    text
      .toLowerCase()
      .replace(/['"]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max)
      .replace(/-+$/, '') || 'demo'
  );
}

export function timestampId() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(
  cmd: string,
  args: string[],
  opts: SpawnOptions & { capture?: boolean; tee?: boolean } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const { capture = true, tee = false, ...spawnOpts } = opts;
    const child = spawn(cmd, args, {
      ...spawnOpts,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', d => {
      stdout += d;
      if (tee) process.stdout.write(d);
    });
    child.stderr?.on('data', d => {
      stderr += d;
      if (tee) process.stderr.write(d);
    });
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export const interactive = () => !!process.stdin.isTTY;

/** Prompts on a TTY. Without one (CI, Claude Code) returns `fallback`, or fails if there is none. */
export async function ask(question: string, fallback?: string): Promise<string> {
  if (!interactive()) {
    if (fallback !== undefined) return fallback;
    throw new UserError(`Showcase needs an answer to "${question.trim()}" but is not running in a terminal. Re-run with the matching flag (see --help).`);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

export async function openInEditor(file: string) {
  const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
  const [cmd, ...args] = editor.split(' ');
  await run(cmd, [...args, file], { capture: false });
}

export function relPath(from: string, to: string) {
  const r = path.relative(from, to);
  return r.startsWith('.') ? r : './' + r;
}

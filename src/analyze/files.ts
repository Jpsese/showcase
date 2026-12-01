import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ALWAYS_IGNORED_DIRS = new Set([
  'node_modules', '.git', '.showcase', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit',
  '.turbo', '.vercel', 'coverage', 'playwright-report', 'test-results', '.cache', 'storybook-static',
]);

const SECRET_FILE = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|crt|cer|jks|keystore|der)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /(^|[-_.])(secret|secrets|credential|credentials|serviceaccount)([-_.]|$)/i,
  /^\.npmrc$|^\.netrc$|^\.pgpass$/i,
];

export const SOURCE_EXT = /\.(tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte|astro)$/;

export function isSecretFile(file: string) {
  const base = path.basename(file);
  return SECRET_FILE.some(re => re.test(base));
}

/** Lists project files, honoring .gitignore when the project is a git repo. */
export function listProjectFiles(root: string): string[] {
  let files: string[] | undefined;
  try {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    }).toString();
    files = out.split('\0').filter(Boolean);
  } catch {
    files = walk(root, root);
  }
  return files.filter(f => {
    if (isSecretFile(f)) return false;
    return !f.split(/[\\/]/).some(seg => ALWAYS_IGNORED_DIRS.has(seg));
  });
}

function walk(root: string, dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.storybook') continue;
    if (ALWAYS_IGNORED_DIRS.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(root, abs, out);
    else if (entry.isFile()) out.push(path.relative(root, abs));
    if (out.length > 50_000) break;
  }
  return out;
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
  [/\b(sk-[A-Za-z0-9_-]{16,}|sk_(live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})\b/g, '[REDACTED]'],
  [/((?:api[_-]?key|secret|token|passwd|private[_-]?key|client[_-]?secret|access[_-]?key)["']?\s*[:=]\s*["'`])([^"'`\n]{8,})(["'`])/gi, '$1[REDACTED]$3'],
];

/** Best-effort scrub of credentials before any source text leaves the machine. */
export function redact(text: string) {
  let out = text;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

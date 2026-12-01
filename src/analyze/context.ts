import fs from 'node:fs';
import path from 'node:path';
import { isSecretFile, redact } from './files.js';
import type { ProjectIndex } from './index.js';

const STOP = new Set(
  'the and for with from that this how what demo demonstrate show showing shows into onto then when where which their about using use user users app page flow able will can new'.split(' '),
);

const stem = (w: string) => w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '');

export function tokens(text: string) {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w)).map(stem))];
}

export interface ContextFile {
  path: string;
  score: number;
  content: string;
}

/** Ranks indexed files against the request and returns the most relevant sources within a size budget. */
export function relevantFiles(root: string, index: ProjectIndex, query: string, budgetChars = 70_000): ContextFile[] {
  const q = tokens(query);
  if (!q.length) return [];
  const testFiles = new Set(index.tests.map(t => t.file));
  const scored = Object.entries(index.files)
    .map(([file, entry]) => {
      const pathTokens = tokens(file.replace(/[A-Z]/g, c => ' ' + c));
      const compTokens = tokens(entry.components.join(' ').replace(/[A-Z]/g, c => ' ' + c));
      const strTokens = tokens(entry.strings.join(' '));
      const routeTokens = tokens(entry.routePaths.join(' '));
      let score = 0;
      for (const t of q) {
        if (pathTokens.includes(t)) score += 3;
        if (compTokens.includes(t)) score += 3;
        if (routeTokens.includes(t)) score += 2;
        if (strTokens.includes(t)) score += 2;
      }
      if (testFiles.has(file) && score > 0) score += 2;
      return { file, score };
    })
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score);

  const out: ContextFile[] = [];
  let used = 0;
  for (const { file, score } of scored.slice(0, 20)) {
    if (isSecretFile(file)) continue;
    let content: string;
    try {
      content = fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    content = redact(content);
    if (content.length > 16_000) content = content.slice(0, 16_000) + '\n/* …truncated… */';
    if (used + content.length > budgetChars) {
      if (out.length >= 3) break;
      continue;
    }
    used += content.length;
    out.push({ path: file, score, content });
  }
  return out;
}

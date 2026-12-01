import fs from 'node:fs';
import path from 'node:path';
import type { Workspace } from './config.js';
import { readJSON, slugify, UserError, writeJSON } from './util.js';

export type DemoSource =
  | { type: 'test'; title: string; file: string; line: number; project: string | null }
  | { type: 'prompt'; prompt: string };

export interface Demo {
  id: string;
  name: string;
  createdAt: string;
  status: 'draft' | 'recorded' | 'exported' | 'failed';
  source: DemoSource;
  framework: string | null;
  lastRun: string | null;
  lastExport: string | null;
}

export const demosDir = (ws: Workspace) => path.join(ws.dir, 'demos');
export const demoDir = (ws: Workspace, id: string) => path.join(demosDir(ws), id);
export const runDir = (ws: Workspace, id: string, runId: string) => path.join(demoDir(ws, id), 'runs', runId);
export const planFile = (ws: Workspace, id: string) => path.join(demoDir(ws, id), 'plan.json');
export const timelineFile = (ws: Workspace, id: string) => path.join(demoDir(ws, id), 'timeline.json');

export function createDemo(ws: Workspace, name: string, source: DemoSource, framework: string | null): Demo {
  const base = slugify(name);
  let id = base;
  for (let i = 2; fs.existsSync(demoDir(ws, id)); i++) id = `${base}-${i}`;
  const demo: Demo = {
    id,
    name,
    createdAt: new Date().toISOString(),
    status: 'draft',
    source,
    framework,
    lastRun: null,
    lastExport: null,
  };
  saveDemo(ws, demo);
  return demo;
}

export function saveDemo(ws: Workspace, demo: Demo) {
  writeJSON(path.join(demoDir(ws, demo.id), 'demo.json'), demo);
}

export function loadDemo(ws: Workspace, id: string): Demo {
  const file = path.join(demoDir(ws, id), 'demo.json');
  if (!fs.existsSync(file)) {
    const known = listDemos(ws).map(d => d.id);
    throw new UserError(`Unknown demo "${id}".` + (known.length ? ` Known demos: ${known.join(', ')}` : ''));
  }
  return readJSON<Demo>(file);
}

export function listDemos(ws: Workspace): Demo[] {
  const dir = demosDir(ws);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(d => fs.existsSync(path.join(dir, d, 'demo.json')))
    .map(d => readJSON<Demo>(path.join(dir, d, 'demo.json')))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

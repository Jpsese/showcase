import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import { analyze, loadIndex } from './analyze/index.js';
import { AIUnavailableError } from './ai/client.js';
import { resolveProvider } from './ai/provider.js';
import type { Workspace } from './config.js';
import { resolvePlaywright, type PlaywrightEnv } from './playwright/env.js';
import { record, stripAnsi } from './playwright/runner.js';
import { extractTestSource, listTests, pickProject } from './playwright/tests.js';
import { repairPlan } from './plan/planner.js';
import { reviewPlan } from './plan/review.js';
import type { Plan } from './plan/schema.js';
import { probeVideo, renderTimeline } from './render/render.js';
import { demoDir, loadDemo, planFile, runDir, saveDemo, timelineFile, type Demo } from './store.js';
import { buildTimeline, loadRun, type RunData } from './timeline/build.js';
import { generateBeats } from './timeline/captions.js';
import { isInteraction } from './timeline/heuristics.js';
import type { Beat, RecordedEvent, Timeline } from './timeline/types.js';
import { ask, interactive, log, readJSON, timestampId, UserError, writeJSON } from './util.js';

export interface RunOptions {
  headed?: boolean;
  ai: boolean;
  yes: boolean;
  captions: boolean;
  out?: string;
  allowDestructive?: boolean;
}

export function allowedOrigins(ws: Workspace) {
  const out = new Set<string>();
  for (const h of [ws.config.baseURL, ...ws.config.allowedHosts]) {
    if (!h) continue;
    try {
      out.add(new URL(h.includes('://') ? h : `https://${h}`).origin);
    } catch {}
  }
  return [...out];
}

function planBeats(plan: Plan, events: RecordedEvent[]): Beat[] {
  const markers = events.filter(e => e.type === 'step').sort((a, b) => a.t! - b.t!);
  const interactions = events.filter(isInteraction);
  const beats: Beat[] = [];
  markers.forEach((m, i) => {
    const step = plan.steps.find(s => s.id === m.stepId);
    if (!step) return;
    const until = markers[i + 1]?.t ?? Infinity;
    const ids = interactions.filter(e => e.t0! >= m.t! && e.t0! < until).map(e => e.id!);
    if (ids.length) beats.push({ eventIds: ids, caption: step.caption, importance: step.importance });
  });
  return beats;
}

interface Diagnosis {
  stepId: string | null;
  error: string;
  url: string | null;
  aria: string | null;
}

function diagnose(run: RunData, errors: string[]): Diagnosis {
  const failure = run.events.find(e => e.type === 'failure');
  const failedAt = failure?.t ?? Infinity;
  const step = run.events.filter(e => e.type === 'step' && e.t! <= failedAt && e.stepId !== '__end__').pop();
  return {
    stepId: step?.stepId ?? null,
    error: stripAnsi(failure?.error ?? errors[0] ?? 'Unknown failure'),
    url: failure?.url ?? null,
    aria: failure?.aria ?? null,
  };
}

function writeDiagnostics(dir: string, d: Diagnosis, errors: string[]) {
  const md = [
    '# Showcase run failed',
    '',
    d.stepId ? `**Failed step:** ${d.stepId}` : '',
    d.url ? `**Page:** ${d.url}` : '',
    '',
    '## Error',
    '```',
    d.error,
    '```',
    errors.length > 1 ? '## Playwright errors\n```\n' + errors.join('\n\n') + '\n```' : '',
    d.aria ? '## Accessibility snapshot at failure\n```yaml\n' + d.aria + '\n```' : '',
  ]
    .filter(s => s !== '')
    .join('\n');
  const file = path.join(dir, 'diagnostics.md');
  fs.writeFileSync(file, md + '\n');
  return file;
}

async function projectFor(ws: Workspace, env: PlaywrightEnv, demo: Demo) {
  if (demo.source.type === 'test') return demo.source.project ?? ws.config.project;
  if (!env.configFile) return 'chromium';
  const listing = await listTests(ws, env);
  return pickProject(listing.projects, ws.config.project);
}

export async function runDemo(ws: Workspace, demoId: string, opts: RunOptions): Promise<string | null> {
  const env = resolvePlaywright(ws);
  let demo = loadDemo(ws, demoId);
  const project = await projectFor(ws, env, demo);
  const maxRepairs = 2;

  for (let attempt = 0; ; attempt++) {
    const runId = timestampId();
    const dir = runDir(ws, demo.id, runId);
    const plan = demo.source.type === 'prompt' ? readJSON<Plan>(planFile(ws, demo.id)) : null;
    const destructive = plan?.steps.filter(s => s.destructive) ?? [];
    if (destructive.length && !(opts.yes && opts.allowDestructive)) {
      const ids = destructive.map(s => s.id).join(', ');
      if (!interactive()) throw new UserError(`Steps ${ids} are marked destructive. Re-run with --yes --allow-destructive once you have approved them.`);
      const confirm = await ask(`Steps ${ids} are marked destructive. Type yes to run them against this environment: `);
      if (confirm !== 'yes') return null;
    }
    log.step(`Recording ${pc.bold(demo.name)} ${pc.dim(`(Playwright ${env.version}${project ? `, ${project}` : ''})`)}`);
    const target =
      demo.source.type === 'test'
        ? ({ type: 'test', file: demo.source.file, line: demo.source.line, project } as const)
        : ({ type: 'plan', plan, project } as const);
    const result = await record(ws, env, target, dir, { headed: opts.headed });
    const run = loadRun(dir);
    demo.lastRun = runId;

    if (!result.ok) {
      const d = diagnose(run, result.errors);
      const file = writeDiagnostics(dir, d, result.errors);
      demo.status = 'failed';
      saveDemo(ws, demo);
      console.log();
      log.error(`Execution failed${d.stepId ? ` at ${pc.bold(d.stepId)}` : ''}. No video was exported.`);
      console.log(pc.dim(d.error.split('\n').slice(0, 6).join('\n')));
      log.dim(`Diagnostic report: ${path.relative(process.cwd(), file)}`);
      if (/Executable doesn't exist|browserType\.launch/i.test(d.error + result.errors.join('\n')))
        log.warn('Playwright browsers are missing. Run `showcase doctor --install-browsers`.');
      if (!plan || !opts.ai || attempt >= maxRepairs) return null;
      const yes = opts.yes || (await ask('Ask Claude to repair the plan using this failure? [Y/n] ', 'n')).toLowerCase() !== 'n';
      if (!yes) return null;
      try {
        log.step('Repairing the plan…');
        const index = loadIndex(ws) ?? (await analyze(ws));
        const repaired = await repairPlan(
          { request: demo.source.type === 'prompt' ? demo.source.prompt : demo.name, index, root: ws.root, baseURL: ws.config.baseURL, allowedOrigins: allowedOrigins(ws), provider: resolveProvider(ws.config) },
          plan,
          d,
        );
        writeJSON(path.join(demoDir(ws, demo.id), `plan.attempt-${attempt + 1}.json`), plan);
        writeJSON(planFile(ws, demo.id), repaired);
        const decision = await reviewPlan(planFile(ws, demo.id), allowedOrigins(ws), { autoApprove: opts.yes, allowDestructive: !!opts.allowDestructive });
        if (decision !== 'run') return null;
        demo = loadDemo(ws, demo.id);
        continue;
      } catch (e) {
        log.error(e instanceof AIUnavailableError ? e.message : `Repair failed: ${(e as Error).message}`);
        return null;
      }
    }

    log.ok(`Recorded ${run.events.filter(isInteraction).length} interactions` + (run.recorder === 'screencast' ? ` and ${run.frames.length} frames` : ''));

    let title = demo.name;
    let beats: Beat[];
    if (plan) {
      beats = planBeats(plan, run.events);
      title = plan.title;
    } else {
      log.step(opts.ai ? 'Writing captions with Claude…' : 'Writing captions…');
      const source = demo.source.type === 'test' ? extractTestSource(ws.root, demo.source) : null;
      const generated = await generateBeats(run.events, { title: demo.name, source, planSummary: null }, resolveProvider(ws.config), opts.ai);
      if (generated.warning) log.warn(generated.warning);
      beats = generated.beats;
      title = generated.title;
    }

    writeJSON(path.join(dir, 'beats.json'), beats);
    let videoStartWallMs: number | undefined;
    if (run.recorder === 'video') {
      if (!run.video) throw new Error('No video was recorded.');
      // recordVideo starts with the page and keeps going until the context closes, so anchor on page creation.
      videoStartWallMs = run.pageOpened ?? (run.pageClosed ?? Date.now()) - (await probeVideo(run.video)).duration * 1000;
    }
    const timeline = buildTimeline(run, { demoId: demo.id, runId, title, beats, config: ws.config, videoStartWallMs });
    writeJSON(timelineFile(ws, demo.id), timeline);
    demo.status = 'recorded';
    saveDemo(ws, demo);
    log.ok(`Timeline: ${timeline.captions.length} captions, ${timeline.zooms.length} zooms, ${timeline.duration.toFixed(1)}s`);
    return exportDemo(ws, demo.id, opts);
  }
}

export async function exportDemo(ws: Workspace, demoId: string, opts: { captions: boolean; out?: string }) {
  const demo = loadDemo(ws, demoId);
  const tf = timelineFile(ws, demo.id);
  if (!fs.existsSync(tf)) throw new UserError(`"${demo.id}" has not been recorded yet. Run \`showcase run ${demo.id}\`.`);
  const timeline = readJSON<Timeline>(tf);
  const dir = runDir(ws, demo.id, timeline.runId);
  const outFile = path.resolve(opts.out ?? path.join(demoDir(ws, demo.id), 'exports', `${demo.id}${opts.captions ? '' : '-no-captions'}.mp4`));
  const tty = process.stdout.isTTY;
  const res = await renderTimeline(timeline, dir, {
    outFile,
    captions: opts.captions && ws.config.captions.enabled,
    fontSize: ws.config.captions.fontSize,
    onProgress: f => tty && process.stdout.write(`\r${pc.cyan('›')} Rendering… ${Math.round(f * 100)}%   `),
  });
  if (tty) process.stdout.write('\r\x1b[2K');
  demo.status = 'exported';
  demo.lastExport = outFile;
  saveDemo(ws, demo);
  log.ok(`Exported ${pc.bold(path.relative(process.cwd(), outFile))} ${pc.dim(`(${res.width}×${res.height}, ${timeline.duration.toFixed(1)}s, captions: ${opts.captions ? 'burned in + .srt/.vtt' : '.srt/.vtt only'})`)}`);
  return outFile;
}

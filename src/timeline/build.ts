import fs from 'node:fs';
import path from 'node:path';
import type { ShowcaseConfig } from '../config.js';
import { clamp, readJSONL } from '../util.js';
import { describeEvent, isInteraction } from './heuristics.js';
import type { Beat, Box, Caption, RecordedEvent, Timeline, Zoom } from './types.js';

export interface RunData {
  runDir: string;
  events: RecordedEvent[];
  mainPage: number;
  frames: { f: string; ts: number }[];
  viewport: { width: number; height: number };
  recorder: 'screencast' | 'video';
  video: string | null;
  pageOpened: number | null;
  pageClosed: number | null;
}

export function loadRun(runDir: string): RunData {
  const events = readJSONL<RecordedEvent>(path.join(runDir, 'events.jsonl'));
  const counts = new Map<number, number>();
  for (const e of events) if (isInteraction(e) && typeof e.page === 'number') counts.set(e.page, (counts.get(e.page) ?? 0) + 1);
  const mainPage = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const pageEvent = events.find(e => e.type === 'page' && e.page === mainPage);
  const closeEvent = events.find(e => e.type === 'page-close' && e.page === mainPage);
  const frames = readJSONL<{ f: string; ts: number }>(path.join(runDir, 'frames', `p${mainPage}`, 'frames.jsonl')).sort((a, b) => a.ts - b.ts);
  return {
    runDir,
    events: events.filter(e => e.page === undefined || e.page === null || e.page === mainPage),
    mainPage,
    frames,
    viewport: pageEvent?.viewport ?? events.find(e => e.viewport)?.viewport ?? { width: 1280, height: 720 },
    recorder: frames.length ? 'screencast' : 'video',
    video: findVideo(runDir) ?? pageEvent?.video ?? null,
    pageOpened: pageEvent?.t ?? null,
    pageClosed: closeEvent?.t ?? null,
  };
}

function findVideo(runDir: string): string | null {
  const out = path.join(runDir, 'pw-output');
  if (!fs.existsSync(out)) return null;
  const stack = [out];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(abs);
      else if (entry.name.endsWith('.webm')) return abs;
    }
  }
  return null;
}

function union(boxes: Box[]): Box | null {
  const valid = boxes.filter(b => b && b.width > 0 && b.height > 0);
  if (!valid.length) return null;
  const x0 = Math.min(...valid.map(b => b.x));
  const y0 = Math.min(...valid.map(b => b.y));
  const x1 = Math.max(...valid.map(b => b.x + b.width));
  const y1 = Math.max(...valid.map(b => b.y + b.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export interface BuildOptions {
  demoId: string;
  runId: string;
  title: string;
  beats: Beat[];
  config: ShowcaseConfig;
  /** Wall-clock start of the video file, for the recordVideo fallback. */
  videoStartWallMs?: number;
}

export function buildTimeline(run: RunData, opts: BuildOptions): Timeline {
  const { config } = opts;
  const interactions = run.events.filter(isInteraction).filter(e => e.t0 && e.t1);
  if (!interactions.length) throw new Error('The run recorded no interactions to build a demo from.');
  const byId = new Map(interactions.map(e => [e.id!, e]));

  const firstFrame = run.frames[0]?.ts ?? opts.videoStartWallMs ?? interactions[0].t0!;
  const lastFrame = run.frames[run.frames.length - 1]?.ts ?? run.pageClosed ?? interactions[interactions.length - 1].t1!;
  const firstNav = interactions.find(e => e.type === 'navigate');
  const firstVisible = interactions.find(e => e.type !== 'navigate') ?? interactions[0];
  const contentStart = Math.max(firstFrame, (firstNav?.t1 ?? firstVisible.t0!) - 250);
  const intro = config.video.title ? { text: opts.title, duration: 1.8 } : null;
  const introEnd = intro ? intro.duration : 0;
  // The intro plays over a held first frame, so the recording itself starts after it.
  const startWall = contentStart - introEnd * 1000;
  const lastEvent = Math.max(...interactions.map(e => e.t1!));
  const endWall = Math.min(Math.max(lastFrame, lastEvent) + 1800, lastEvent + 1800);
  const sec = (wall: number) => Math.max(0, (wall - startWall) / 1000);
  let duration = Math.round(sec(endWall) * 1000) / 1000;

  const beats = opts.beats
    .map(b => ({ ...b, events: b.eventIds.map(id => byId.get(id)).filter((e): e is RecordedEvent => !!e) }))
    .filter(b => b.events.length)
    .sort((a, b) => a.events[0].t0! - b.events[0].t0!);

  // Captions are laid out back to back with a readable minimum duration; they may trail fast actions slightly.
  const MIN_CAPTION = 1.5;
  const captions: Caption[] = [];
  const captioned = beats.filter(b => b.caption.trim() && sec(Math.max(...b.events.map(e => e.t1!))) > introEnd);
  let cursor = introEnd + 0.1;
  captioned.forEach((b, i) => {
    const start = Math.max(cursor, sec(Math.min(...b.events.map(e => e.t0!))) - 0.45);
    if (start > duration + 1) return;
    const next = captioned[i + 1];
    const nextStart = next ? sec(Math.min(...next.events.map(e => e.t0!))) - 0.45 : duration;
    const desiredEnd = Math.max(sec(Math.max(...b.events.map(e => e.t1!))) + 1.1, start + 1.8);
    const end = Math.max(start + MIN_CAPTION, Math.min(desiredEnd, nextStart - 0.08));
    captions.push({ id: `c${captions.length + 1}`, start: round(start), end: round(end), text: b.caption.trim() });
    cursor = end + 0.08;
  });

  // The renderer holds the last frame, so the video can run past the recording to finish the last caption.
  const lastCaption = captions[captions.length - 1];
  if (lastCaption && lastCaption.end + 0.4 > duration) duration = round(Math.min(lastCaption.end + 0.4, duration + 2.5));
  for (const c of captions) c.end = Math.min(c.end, duration);

  const zooms: Zoom[] = [];
  if (config.zoom.enabled) {
    const vw = run.viewport.width;
    const vh = run.viewport.height;
    const { minScale, maxScale, transition } = config.zoom;
    for (const b of beats) {
      if (b.importance !== 'high') continue;
      const fit = (box: Box | null) => {
        if (!box) return null;
        const w = Math.max(box.width * 1.4 + 160, vw / maxScale);
        const h = Math.max(box.height * 1.4 + 120, vh / maxScale);
        const scale = Math.min(vw / w, vh / h, maxScale);
        return scale >= minScale ? { box, scale } : null;
      };
      const boxes = b.events.map(e => e.box).filter((x): x is Box => !!x);
      const target = fit(union(boxes)) ?? fit(boxes[0] ?? null);
      if (!target) continue;
      const { box, scale } = target;
      const halfW = vw / scale / 2;
      const halfH = vh / scale / 2;
      const center = {
        x: round(clamp(box.x + box.width / 2, halfW, vw - halfW)),
        y: round(clamp(box.y + box.height / 2, halfH, vh - halfH)),
      };
      const start = Math.max(introEnd, sec(Math.min(...b.events.map(e => e.t0!))) - transition - 0.15);
      const end = Math.min(duration - transition, Math.max(sec(Math.max(...b.events.map(e => e.t1!))) + 0.9, start + transition + 1.1));
      if (end - start < transition * 1.5) continue;
      const prev = zooms[zooms.length - 1];
      if (prev && start < prev.end) prev.end = round(Math.max(prev.start + transition, start));
      zooms.push({ id: `z${zooms.length + 1}`, start: round(start), end: round(end), scale: round(scale), center, transition, eventIds: b.eventIds });
    }
  }

  const source: Timeline['source'] =
    run.recorder === 'screencast'
      ? { kind: 'frames', framesDir: path.join('frames', `p${run.mainPage}`), startWallMs: startWall, contentStartWallMs: contentStart }
      : { kind: 'video', file: run.video ?? '', offsetSeconds: Math.max(0, (contentStart - (opts.videoStartWallMs ?? contentStart)) / 1000), holdSeconds: introEnd };

  return {
    version: 1,
    demoId: opts.demoId,
    runId: opts.runId,
    title: opts.title,
    source,
    viewport: run.viewport,
    duration,
    output: { fps: config.video.fps, maxWidth: config.video.maxWidth },
    intro,
    captions,
    zooms,
    events: interactions.map(e => ({
      id: e.id!,
      kind: e.type === 'action' ? e.action! : e.type,
      label: describeEvent(e),
      start: round(sec(e.t0!)),
      end: round(sec(e.t1!)),
      ok: e.ok !== false,
    })),
  };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

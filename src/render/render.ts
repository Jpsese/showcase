import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Timeline } from '../timeline/types.js';
import { readJSONL, run } from '../util.js';
import { buildAss, buildSrt, buildVtt } from './ass.js';
import { zoompanExpressions } from './camera.js';

export function ffmpegPath(): string {
  if (process.env.SHOWCASE_FFMPEG) return process.env.SHOWCASE_FFMPEG;
  const bundled = createRequire(import.meta.url)('ffmpeg-static') as string | null;
  if (!bundled || !fs.existsSync(bundled)) throw new Error('ffmpeg not found. Set SHOWCASE_FFMPEG to an ffmpeg binary with libass and libx264.');
  return bundled;
}

function jpegSize(file: string): { width: number; height: number } {
  const buf = fs.readFileSync(file);
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error(`Could not read JPEG size of ${file}`);
}

export async function probeVideo(file: string) {
  const res = await run(ffmpegPath(), ['-hide_banner', '-i', file]);
  const size = res.stderr.match(/Video:.*?(\d{2,5})x(\d{2,5})/);
  const dur = res.stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return {
    width: size ? +size[1] : 1280,
    height: size ? +size[2] : 720,
    duration: dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : 0,
  };
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export interface RenderOptions {
  outFile: string;
  captions: boolean;
  fontSize: number | null;
  onProgress?: (fraction: number) => void;
}

export async function renderTimeline(t: Timeline, runDir: string, opts: RenderOptions) {
  const workDir = path.join(path.dirname(opts.outFile), '.render');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const fps = t.output.fps;
  const inputArgs: string[] = [];
  const preFilters: string[] = [];
  let src: { width: number; height: number };

  if (t.source.kind === 'frames') {
    const framesDir = path.join(runDir, t.source.framesDir);
    const frames = readJSONL<{ f: string; ts: number }>(path.join(framesDir, 'frames.jsonl')).sort((a, b) => a.ts - b.ts);
    if (!frames.length) throw new Error('This recording has no video frames.');
    const start = t.source.startWallMs;
    const content = t.source.contentStartWallMs ?? start;
    const end = start + t.duration * 1000;
    // Frames before the content start (blank page, intro hold) show the first loaded frame instead.
    let first = frames.findIndex(f => f.ts > content) - 1;
    if (first < 0) first = frames[0].ts > content ? 0 : frames.length - 1;
    const used = frames.slice(first).filter((f, i) => i === 0 || f.ts < end);
    const list = ['ffconcat version 1.0'];
    used.forEach((f, i) => {
      const from = i === 0 ? start : f.ts;
      const to = i + 1 < used.length ? used[i + 1].ts : end;
      const dur = Math.max(0.001, (to - from) / 1000);
      list.push(`file '${path.join(framesDir, f.f).replace(/'/g, "'\\''")}'`, `duration ${dur.toFixed(4)}`);
    });
    list.push(`file '${path.join(framesDir, used[used.length - 1].f).replace(/'/g, "'\\''")}'`);
    fs.writeFileSync(path.join(workDir, 'frames.ffconcat'), list.join('\n') + '\n');
    inputArgs.push('-f', 'concat', '-safe', '0', '-i', path.join(workDir, 'frames.ffconcat'));
    src = jpegSize(path.join(framesDir, used[0].f));
  } else {
    if (!t.source.file || !fs.existsSync(t.source.file)) throw new Error('Recorded video file is missing.');
    inputArgs.push('-ss', t.source.offsetSeconds.toFixed(3), '-i', t.source.file);
    if (t.source.holdSeconds > 0) preFilters.push(`tpad=start_mode=clone:start_duration=${t.source.holdSeconds.toFixed(3)}`);
    src = await probeVideo(t.source.file);
  }

  const outW = even(Math.min(t.output.maxWidth, src.width));
  const outH = even((outW * src.height) / src.width);
  // Zoompan positions are integer pixels; oversampling 2× hides the stair-stepping during slow pans.
  const upW = outW * 2;
  const upH = outH * 2;
  const cam = zoompanExpressions(t, fps);

  fs.writeFileSync(path.join(workDir, 'overlay.ass'), buildAss(t, outW, outH, { captions: opts.captions, fontSize: opts.fontSize }));
  const filters = [
    ...preFilters,
    `fps=${fps}`,
    `tpad=stop_mode=clone:stop_duration=3`,
    `scale=${upW}:${upH}:flags=lanczos`,
    'setsar=1',
    cam.hasZoom ? `zoompan=z='${cam.z}':x='${cam.x}':y='${cam.y}':d=1:s=${outW}x${outH}:fps=${fps}` : `scale=${outW}:${outH}:flags=lanczos`,
    `fade=t=in:st=0:d=0.35`,
    `fade=t=out:st=${Math.max(0, t.duration - 0.5).toFixed(2)}:d=0.5`,
    `ass=overlay.ass`,
    'format=yuv420p',
  ];
  fs.writeFileSync(path.join(workDir, 'filters.txt'), `[0:v]${filters.join(',')}[v]`);

  fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
  const args = [
    '-hide_banner', '-y', '-loglevel', 'error', '-progress', 'pipe:1',
    ...inputArgs,
    '-filter_complex_script', 'filters.txt',
    '-map', '[v]',
    '-t', t.duration.toFixed(3),
    '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    path.resolve(opts.outFile),
  ];
  const res = await runWithProgress(ffmpegPath(), args, workDir, t.duration, opts.onProgress);
  if (res.code !== 0) throw new Error(`ffmpeg failed:\n${res.stderr.slice(-3000)}`);

  const base = opts.outFile.replace(/\.mp4$/i, '');
  fs.writeFileSync(`${base}.srt`, buildSrt(t));
  fs.writeFileSync(`${base}.vtt`, buildVtt(t));
  fs.rmSync(workDir, { recursive: true, force: true });
  return { width: outW, height: outH, file: opts.outFile };
}

async function runWithProgress(cmd: string, args: string[], cwd: string, duration: number, onProgress?: (f: number) => void) {
  const { spawn } = await import('node:child_process');
  return new Promise<{ code: number; stderr: string }>((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stdout.on('data', d => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && onProgress && duration > 0) onProgress(Math.min(1, +m[m.length - 1].split('=')[1] / 1e6 / duration));
    });
    child.stderr.on('data', d => (stderr += d));
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? 1, stderr }));
  });
}

import type { Timeline } from '../timeline/types.js';

const ts = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const sec = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

const clean = (text: string) => text.replace(/\\/g, '/').replace(/[{}]/g, m => (m === '{' ? '(' : ')')).replace(/\r?\n/g, '\\N');

export function buildAss(t: Timeline, width: number, height: number, opts: { captions: boolean; fontSize: number | null }) {
  const fs = opts.fontSize ?? Math.round(height * 0.04);
  const pad = Math.round(fs * 0.5);
  const marginV = Math.round(height * 0.065);
  const marginH = Math.round(width * 0.12);
  const font = process.platform === 'darwin' ? 'Helvetica Neue' : 'Arial';
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${font},${fs},&H00FFFFFF,&H000000FF,&H26271811,&H00000000,0,0,0,0,100,100,0.3,0,3,${pad},0,2,${marginH},${marginH},${marginV},1`,
    `Style: Title,${font},${Math.round(fs * 1.75)},&H00FFFFFF,&H000000FF,&H00000000,&H00000000,1,0,0,0,100,100,0.5,0,1,0,0,5,${marginH},${marginH},0,1`,
    `Style: Dim,${font},10,&H50271811,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  if (t.intro) {
    const d = t.intro.duration;
    lines.push(`Dialogue: 0,${ts(0)},${ts(d)},Dim,,0,0,0,,{\\pos(0,0)\\p1\\fad(0,450)}m 0 0 l ${width} 0 ${width} ${height} 0 ${height}{\\p0}`);
    lines.push(`Dialogue: 1,${ts(0)},${ts(d)},Title,,0,0,0,,{\\fad(250,400)}${clean(t.intro.text)}`);
  }
  if (opts.captions) {
    for (const c of t.captions) {
      if (c.end <= c.start || !c.text.trim()) continue;
      lines.push(`Dialogue: 2,${ts(c.start)},${ts(c.end)},Caption,,0,0,0,,{\\fad(160,160)}${clean(c.text)}`);
    }
  }
  return lines.join('\n') + '\n';
}

const srtTime = (s: number, sep: ',' | '.') => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
};

export function buildSrt(t: Timeline) {
  return t.captions.map((c, i) => `${i + 1}\n${srtTime(c.start, ',')} --> ${srtTime(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function buildVtt(t: Timeline) {
  return 'WEBVTT\n\n' + t.captions.map(c => `${srtTime(c.start, '.')} --> ${srtTime(c.end, '.')}\n${c.text}\n`).join('\n');
}

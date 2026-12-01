import type { Timeline } from '../timeline/types.js';

interface Key {
  t: number;
  z: number;
  cx: number;
  cy: number;
}

/** Turns zoom segments into camera keyframes (CSS px), easing between consecutive keys. */
export function cameraKeys(t: Timeline): Key[] {
  const { width: vw, height: vh } = t.viewport;
  const rest = { z: 1, cx: vw / 2, cy: vh / 2 };
  const keys: Key[] = [{ t: 0, ...rest }];
  const zooms = [...t.zooms].filter(z => z.scale > 1.01 && z.end > z.start).sort((a, b) => a.start - b.start);
  const push = (k: Key) => {
    const last = keys[keys.length - 1];
    if (k.t <= last.t + 0.001) {
      if (k.t >= last.t - 0.001) keys[keys.length - 1] = { ...k, t: last.t };
      return;
    }
    keys.push(k);
  };
  zooms.forEach((z, i) => {
    const tr = Math.max(0.15, z.transition);
    const zoomed = { z: z.scale, cx: z.center.x, cy: z.center.y };
    const last = keys[keys.length - 1];
    push({ t: z.start, z: last.z, cx: last.cx, cy: last.cy });
    push({ t: Math.min(z.start + tr, z.end), ...zoomed });
    const next = zooms[i + 1];
    push({ t: z.end, ...zoomed });
    if (!next || next.start - z.end > tr + 0.25) push({ t: z.end + tr, ...rest });
  });
  return keys;
}

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();

function piecewise(keys: Key[], pick: (k: Key) => number, T: string) {
  let expr = n(pick(keys[keys.length - 1]));
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i];
    const b = keys[i + 1];
    const va = pick(a);
    const vb = pick(b);
    let seg: string;
    if (Math.abs(vb - va) < 1e-6) seg = n(va);
    else {
      const u = `((${T}-${n(a.t)})/${n(b.t - a.t)})`;
      // smootherstep: u³(u(6u−15)+10)
      seg = `(${n(va)}+(${n(vb - va)})*${u}*${u}*${u}*(${u}*(6*${u}-15)+10))`;
    }
    expr = `if(lt(${T},${n(b.t)}),${seg},${expr})`;
  }
  return expr;
}

/** zoompan expressions operating on an input of size iw×ih whose CSS viewport is vw×vh. */
export function zoompanExpressions(t: Timeline, fps: number) {
  const keys = cameraKeys(t);
  const T = `(on/${fps})`;
  const sx = `(iw/${t.viewport.width})`;
  const sy = `(ih/${t.viewport.height})`;
  const z = piecewise(keys, k => k.z, T);
  const cx = piecewise(keys, k => k.cx, T);
  const cy = piecewise(keys, k => k.cy, T);
  return {
    z,
    x: `clip(${cx}*${sx}-iw/zoom/2,0,iw-iw/zoom)`,
    y: `clip(${cy}*${sy}-ih/zoom/2,0,ih-ih/zoom)`,
    hasZoom: keys.length > 1,
  };
}

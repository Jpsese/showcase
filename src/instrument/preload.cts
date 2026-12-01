/*
 * Loaded into Playwright worker processes via NODE_OPTIONS=--require.
 * Hooks Playwright's client instrumentation (the same channel its own test fixtures use)
 * to record frames + interaction metadata and to pace actions for a watchable demo,
 * without modifying the user's tests.
 */
import fs = require('node:fs');
import path = require('node:path');
import { AsyncLocalStorage } from 'node:async_hooks';

const RUN_DIR = process.env.SHOWCASE_RUN_DIR;
const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !isNaN(+v) ? +v : d);
const PRE_MS = num(process.env.SHOWCASE_PACE_BEFORE, 350);
const POST_MS = num(process.env.SHOWCASE_PACE_AFTER, 700);
const TYPING = process.env.SHOWCASE_TYPING !== '0';
const CURSOR = process.env.SHOWCASE_CURSOR !== '0';
const SCREENCAST = process.env.SHOWCASE_SCREENCAST !== '0';
const JPEG_QUALITY = num(process.env.SHOWCASE_JPEG_QUALITY, 88);
const DPR = num(process.env.SHOWCASE_DPR, 2);

const internal = new AsyncLocalStorage<boolean>();
const debug = (...a: unknown[]) => { if (process.env.SHOWCASE_DEBUG) console.error('[showcase]', ...a); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

type Box = { x: number; y: number; width: number; height: number };
interface PageState {
  index: number;
  framesDir: string;
  frameCount: number;
  mouse: { x: number; y: number } | null;
  screencasting: boolean;
}

const pages = new WeakMap<any, PageState>();
const masks = new Set<string>();
let pageCounter = 0;
let eventCounter = 0;
let patched = false;

function emit(event: Record<string, unknown>) {
  fs.appendFileSync(path.join(RUN_DIR!, 'events.jsonl'), JSON.stringify({ pid: process.pid, ...event }) + '\n');
}

function mask(value: unknown) {
  if (typeof value !== 'string') return value;
  let out = value;
  for (const m of masks) if (m) out = out.split(m).join('•'.repeat(Math.min(m.length, 8)));
  return out;
}

const OVERLAY = String.raw`(() => {
  if (window.top !== window || window.__showcaseOverlay) return;
  window.__showcaseOverlay = true;
  let root, cursor;
  const KEY = '__showcase_mouse';
  const place = (x, y) => { if (cursor) cursor.style.transform = 'translate(' + (x - 4) + 'px,' + (y - 3) + 'px)'; };
  const install = () => {
    if (root && root.host.isConnected) return;
    const host = document.createElement('showcase-overlay');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block;';
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<style>' +
      '.c{position:fixed;left:0;top:0;width:26px;height:26px;transform:translate(-200px,-200px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.35));}' +
      '.r{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(99,102,241,.28);border:2px solid rgba(99,102,241,.95);animation:r .55s cubic-bezier(.2,.7,.3,1) forwards;}' +
      '@keyframes r{from{transform:scale(.25);opacity:1}to{transform:scale(1.5);opacity:0}}' +
      '</style><svg class="c" viewBox="0 0 26 26"><path d="M4 2.5l15.5 11.2-6.6 1.2 3.9 7.6-3 1.5-3.9-7.6-4.9 4.6z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    cursor = root.querySelector('.c');
    (document.body || document.documentElement).appendChild(host);
    try { const p = JSON.parse(sessionStorage.getItem(KEY) || 'null'); if (p) place(p.x, p.y); } catch {}
  };
  addEventListener('mousemove', e => { install(); place(e.clientX, e.clientY); try { sessionStorage.setItem(KEY, JSON.stringify({ x: e.clientX, y: e.clientY })); } catch {} }, true);
  addEventListener('mousedown', e => {
    install();
    const r = document.createElement('div');
    r.className = 'r'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
    root.appendChild(r); setTimeout(() => r.remove(), 650);
  }, true);
  const boot = () => { install(); setInterval(install, 500); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();`;

function describeElement(el: Element) {
  const r = el.getBoundingClientRect();
  const h = el as HTMLElement & { labels?: NodeListOf<HTMLLabelElement>; placeholder?: string; value?: string };
  const tag = el.tagName.toLowerCase();
  const type = el.getAttribute('type');
  const implicitRole: Record<string, string> = {
    button: 'button', a: 'link', select: 'combobox', textarea: 'textbox', h1: 'heading', h2: 'heading', h3: 'heading',
  };
  let role = el.getAttribute('role') || implicitRole[tag] || null;
  if (tag === 'input') role = type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : type === 'submit' || type === 'button' ? 'button' : 'textbox';
  const label =
    el.getAttribute('aria-label') ||
    (h.labels && h.labels[0] ? h.labels[0].innerText.trim() : '') ||
    h.placeholder ||
    el.getAttribute('title') ||
    el.getAttribute('name') ||
    '';
  const text = (h.innerText || (type === 'submit' || type === 'button' ? h.value : '') || '').trim().replace(/\s+/g, ' ');
  return {
    box: { x: r.x, y: r.y, width: r.width, height: r.height },
    tag,
    type,
    role,
    label: label.slice(0, 120) || null,
    text: text.slice(0, 160) || null,
    password: type === 'password',
  };
}

async function describe(locator: any, timeout: number) {
  try {
    return await internal.run(true, () => locator.evaluate(describeElement, undefined, { timeout }));
  } catch {
    return null;
  }
}

function inViewport(box: Box, vp: { width: number; height: number }) {
  return box.width > 0 && box.height > 0 && box.y >= 0 && box.x >= 0 && box.y + box.height <= vp.height && box.x + box.width <= vp.width;
}

async function glide(page: any, state: PageState, to: { x: number; y: number }) {
  const vp = page.viewportSize() ?? { width: 1280, height: 720 };
  const from = state.mouse ?? { x: vp.width * 0.55, y: vp.height * 0.62 };
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (dist < 2) return;
  const duration = Math.min(800, Math.max(280, 220 + dist * 0.55));
  const steps = Math.max(8, Math.round(duration / 18));
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    await page.mouse.move(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
    await sleep(duration / steps);
  }
  state.mouse = to;
}

async function captureFailure(page: any, error: unknown) {
  let aria: string | null = null;
  try {
    aria = await internal.run(true, () => page.locator('body').ariaSnapshot({ timeout: 2000 }));
  } catch {}
  emit({
    type: 'failure',
    page: pages.get(page)?.index ?? null,
    t: Date.now(),
    url: safeUrl(page),
    error: String((error as Error)?.message ?? error).slice(0, 4000),
    aria: aria ? aria.slice(0, 30000) : null,
  });
}

const safeUrl = (page: any) => {
  try {
    return page.url();
  } catch {
    return null;
  }
};

const POINTER = new Set(['click', 'dblclick', 'tap', 'check', 'uncheck', 'setChecked', 'hover', 'selectOption', 'fill', 'clear', 'pressSequentially', 'type', 'dragTo']);
const TYPEABLE = new Set([null, 'text', 'email', 'search', 'tel', 'url', 'password', 'number']);

async function typeInto(locator: any, originalFill: Function, args: any[], info: any) {
  const [value, options] = args;
  if (!TYPING || typeof value !== 'string' || value.length === 0 || value.length > 120 || !info) return null;
  const typeable = info.tag === 'textarea' || (info.tag === 'input' && TYPEABLE.has(info.type));
  if (!typeable) return null;
  await originalFill.call(locator, '', options);
  const delay = Math.min(70, Math.max(18, 1400 / value.length));
  await locator.pressSequentially(value, { delay, timeout: options?.timeout });
  if ((await locator.inputValue({ timeout: 1000 }).catch(() => null)) !== value) await originalFill.call(locator, value, options);
  return { done: true };
}

async function instrumentAction(action: string, locator: any, original: Function, self: any, args: any[]) {
  const page = locator.page();
  const state = pages.get(page);
  if (!state) return original.apply(self, args);
  const vp = page.viewportSize();
  let info = await describe(locator, 2500);
  if (info && vp && !inViewport(info.box, vp) && POINTER.has(action)) {
    await internal.run(true, () => locator.scrollIntoViewIfNeeded({ timeout: 2000 })).catch(() => {});
    info = (await describe(locator, 500)) ?? info;
  }
  if (CURSOR && info && POINTER.has(action) && info.box.width > 0) {
    await glide(page, state, { x: info.box.x + info.box.width / 2, y: info.box.y + info.box.height / 2 });
  }
  await sleep(PRE_MS);
  const event: Record<string, unknown> = {
    type: 'action',
    id: `e${++eventCounter}`,
    action,
    page: state.index,
    locator: String(locator).replace(/^Locator@/, ''),
    element: info,
    box: info?.box ?? null,
    viewport: vp,
    url: safeUrl(page),
  };
  if (['fill', 'pressSequentially', 'type', 'selectOption', 'press'].includes(action)) {
    const v = args[0];
    event.value = info?.password ? '••••••••' : mask(typeof v === 'string' ? v.slice(0, 200) : Array.isArray(v) ? v.map(String).join(', ') : v && typeof v === 'object' ? (v.label ?? v.value ?? null) : null);
  }
  event.t0 = Date.now();
  try {
    let result;
    const typed = action === 'fill' ? await internal.run(true, () => typeInto(locator, original, args, info)) : null;
    if (!typed) result = await internal.run(true, () => original.apply(self, args));
    event.t1 = Date.now();
    event.ok = true;
    emit(event);
    if (CURSOR && info && POINTER.has(action)) state.mouse = { x: info.box.x + info.box.width / 2, y: info.box.y + info.box.height / 2 };
    await sleep(POST_MS);
    return result;
  } catch (error) {
    event.t1 = Date.now();
    event.ok = false;
    event.error = String((error as Error)?.message ?? error).slice(0, 2000);
    emit(event);
    await captureFailure(page, error);
    throw error;
  }
}

function patchPrototypes(page: any) {
  if (patched) return;
  patched = true;
  const LocatorProto = Object.getPrototypeOf(page.locator('html'));
  const PageProto = Object.getPrototypeOf(page);
  for (const name of ['click', 'dblclick', 'tap', 'fill', 'clear', 'check', 'uncheck', 'setChecked', 'selectOption', 'hover', 'press', 'pressSequentially', 'type', 'setInputFiles']) {
    const original = LocatorProto[name];
    if (typeof original !== 'function' || original.__showcase) continue;
    const wrapped = function (this: any, ...args: any[]) {
      if (internal.getStore()) return original.apply(this, args);
      return instrumentAction(name, this, original, this, args);
    };
    wrapped.__showcase = true;
    LocatorProto[name] = wrapped;
  }
  for (const name of ['click', 'dblclick', 'tap', 'fill', 'check', 'uncheck', 'selectOption', 'hover', 'press', 'type', 'setInputFiles']) {
    const original = PageProto[name];
    if (typeof original !== 'function' || original.__showcase) continue;
    const wrapped = function (this: any, selector: string, ...rest: any[]) {
      if (internal.getStore() || typeof selector !== 'string') return original.call(this, selector, ...rest);
      const page = this;
      const viaPage = function (this: any, ...r: any[]) {
        return original.call(page, selector, ...r);
      };
      return instrumentAction(name, page.locator(selector), viaPage, page, rest);
    };
    wrapped.__showcase = true;
    PageProto[name] = wrapped;
  }

  const goto = PageProto.goto;
  if (typeof goto === 'function' && !goto.__showcase) {
    PageProto.goto = async function (this: any, url: string, ...rest: any[]) {
      if (internal.getStore()) return goto.call(this, url, ...rest);
      const state = pages.get(this);
      const event: Record<string, unknown> = { type: 'navigate', id: `e${++eventCounter}`, page: state?.index ?? null, url, t0: Date.now() };
      try {
        const res = await internal.run(true, () => goto.call(this, url, ...rest));
        emit({ ...event, t1: Date.now(), ok: true, resolvedUrl: safeUrl(this) });
        await sleep(POST_MS);
        return res;
      } catch (error) {
        emit({ ...event, t1: Date.now(), ok: false, error: String((error as Error)?.message ?? error).slice(0, 2000) });
        await captureFailure(this, error);
        throw error;
      }
    };
    PageProto.goto.__showcase = true;
  }

  // expect(locator).toX() funnels through Locator._expect in every recent Playwright version.
  const expectImpl = LocatorProto._expect;
  if (typeof expectImpl === 'function' && !expectImpl.__showcase) {
    LocatorProto._expect = async function (this: any, expression: string, options: any) {
      if (internal.getStore()) return expectImpl.call(this, expression, options);
      const page = this.page();
      const state = pages.get(page);
      const t0 = Date.now();
      const result = await internal.run(true, () => expectImpl.call(this, expression, options));
      if (!state) return result;
      const ok = !!result?.matches !== !!options?.isNot;
      const info = ok && !options?.isNot ? await describe(this, 400) : null;
      emit({
        type: 'assert',
        id: `e${++eventCounter}`,
        page: state.index,
        locator: String(this).replace(/^Locator@/, ''),
        expression,
        isNot: !!options?.isNot,
        expected: mask(options?.expectedText?.[0]?.string ?? options?.expectedValue ?? null),
        element: info,
        box: info?.box ?? null,
        viewport: page.viewportSize(),
        t0,
        t1: Date.now(),
        ok,
      });
      if (!ok) await captureFailure(page, new Error(`Assertion ${expression} failed for ${this}`));
      else await sleep(Math.min(POST_MS, 500));
      return result;
    };
    LocatorProto._expect.__showcase = true;
  }
}

const pageReady = new WeakMap<any, Promise<void>>();

function onPage(page: any): Promise<void> {
  let ready = pageReady.get(page);
  if (!ready) {
    ready = startPage(page).catch(e => debug('page setup failed', e));
    pageReady.set(page, ready);
  }
  return ready;
}

async function startPage(page: any) {
  const index = pageCounter++;
  const framesDir = path.join(RUN_DIR!, 'frames', `p${index}`);
  fs.mkdirSync(framesDir, { recursive: true });
  const state: PageState = { index, framesDir, frameCount: 0, mouse: null, screencasting: false };
  pages.set(page, state);
  patchPrototypes(page);
  const viewport = page.viewportSize();
  let dpr = 1;
  try {
    dpr = await internal.run(true, () => page.evaluate(() => window.devicePixelRatio));
  } catch {}
  if (SCREENCAST && page.screencast && typeof page.screencast.start === 'function') {
    const indexFile = path.join(framesDir, 'frames.jsonl');
    const scale = Math.max(dpr, DPR);
    const size = viewport ? { width: Math.round(viewport.width * scale), height: Math.round(viewport.height * scale) } : undefined;
    try {
      await internal.run(true, () =>
        page.screencast.start({
          size,
          quality: JPEG_QUALITY,
          onFrame: (frame: { data: Buffer; timestamp: number }) => {
            if (state.frameCount < 2) debug('frame', state.index, frame.timestamp);
            const name = String(++state.frameCount).padStart(6, '0') + '.jpg';
            fs.writeFileSync(path.join(framesDir, name), frame.data);
            fs.appendFileSync(indexFile, JSON.stringify({ f: name, ts: frame.timestamp }) + '\n');
          },
        }),
      );
      state.screencasting = true;
      debug('screencast started', index, size);
    } catch (e) {
      emit({ type: 'warning', message: 'screencast failed: ' + String((e as Error)?.message ?? e) });
    }
  }
  emit({
    type: 'page',
    page: index,
    t: Date.now(),
    viewport,
    dpr,
    recorder: state.screencasting ? 'screencast' : 'video',
    video: state.screencasting ? null : await safeVideoPath(page),
  });
  page.on('close', () => emit({ type: 'page-close', page: index, t: Date.now() }));
}

async function safeVideoPath(page: any) {
  try {
    return (await page.video()?.path()) ?? null;
  } catch {
    return null;
  }
}

const contexts = new WeakSet<any>();

async function onContext(context: any) {
  contexts.add(context);
  patchContextProto(context);
  if (CURSOR) await context.addInitScript(OVERLAY).catch(() => {});
  // Popups arrive via the event; pages from newPage() are awaited in the wrapper below.
  context.on('page', (p: any) => void onPage(p));
  for (const p of context.pages()) await onPage(p);
}

// The 'page' event isn't awaited, so the test could navigate before recording starts.
function patchContextProto(context: any) {
  const proto = Object.getPrototypeOf(context);
  const newPage = proto.newPage;
  if (typeof newPage !== 'function' || newPage.__showcase) return;
  proto.newPage = async function (this: any, ...args: unknown[]) {
    const page = await newPage.apply(this, args);
    if (contexts.has(this)) await onPage(page);
    return page;
  };
  proto.newPage.__showcase = true;
}

async function onContextClosing(context: any) {
  debug('context closing', context.pages().length);
  for (const p of context.pages()) {
    const state = pages.get(p);
    if (state?.screencasting) {
      state.screencasting = false;
      await internal.run(true, () => p.screencast.stop()).catch(() => {});
    }
  }
}

function attach(playwright: any) {
  const instrumentation = playwright?._instrumentation;
  if (!instrumentation || typeof instrumentation.addListener !== 'function') return false;
  instrumentation.addListener({
    runAfterCreateBrowserContext: async (context: any) => onContext(context),
    runBeforeCloseBrowserContext: async (context: any) => onContextClosing(context),
  });
  return true;
}

if (RUN_DIR) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  (globalThis as any).__showcase = {
    step: (step: { id: string; description?: string }) => emit({ type: 'step', stepId: step.id, description: step.description ?? null, t: Date.now() }),
    mask: (value: string) => masks.add(value),
  };
  const Module = require('node:module');
  const originalLoad = Module._load;
  let attached = false;
  Module._load = function (request: string, ...rest: unknown[]) {
    const result = originalLoad.call(this, request, ...rest);
    if (!attached && typeof request === 'string' && /(^|[\\/])playwright(-core)?$/.test(request)) {
      try {
        attached = attach(result);
      } catch {}
    }
    return result;
  };
}

import type { Beat, Importance, RecordedEvent } from './types.js';

const PRIMARY_ACTION = /\b(new|create|add|save|submit|send|publish|confirm|sign ?(in|up)|log ?in|register|continue|next|checkout|pay|buy|invite|upload|export|import|apply|start|launch|book|order|done|finish)\b/i;

export const isInteraction = (e: RecordedEvent) => e.type === 'action' || e.type === 'assert' || e.type === 'navigate';

function fromLocator(locator: string | undefined) {
  if (!locator) return null;
  const m =
    locator.match(/name: ['"]([^'"]+)['"]/) ??
    locator.match(/getBy(?:Label|Text|Placeholder|Title|AltText|TestId)\(['"]([^'"]+)['"]/) ??
    locator.match(/name: \/(.+?)\//);
  return m ? m[1] : null;
}

export function targetName(e: RecordedEvent): string | null {
  const el = e.element;
  const raw = (e.action === 'fill' || e.action === 'selectOption' ? el?.label || fromLocator(e.locator) : null) ?? el?.text ?? el?.label ?? fromLocator(e.locator);
  if (!raw) return null;
  return raw.length > 48 ? raw.slice(0, 45).trimEnd() + '…' : raw;
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

export function describeEvent(e: RecordedEvent): string {
  const name = targetName(e);
  if (e.type === 'navigate') {
    let p = e.url ?? '';
    try {
      p = new URL(e.resolvedUrl ?? e.url ?? '', 'http://x').pathname;
    } catch {}
    return p === '/' || !p ? 'Open the app' : `Open ${p}`;
  }
  if (e.type === 'assert') {
    if (e.expected && /text/.test(e.expression ?? '')) return `“${e.expected}” appears`;
    return name ? `${name} is shown` : 'The result is shown';
  }
  switch (e.action) {
    case 'click':
    case 'tap':
    case 'dblclick':
      return name ? `Click “${name}”` : 'Click';
    case 'fill':
    case 'pressSequentially':
    case 'type':
      return name ? `Enter the ${lowerFirst(name)}` : 'Enter text';
    case 'selectOption':
      return name ? `Set ${lowerFirst(name)} to ${e.value ?? 'an option'}` : `Choose ${e.value ?? 'an option'}`;
    case 'check':
      return name ? `Turn on ${lowerFirst(name)}` : 'Check the option';
    case 'uncheck':
      return name ? `Turn off ${lowerFirst(name)}` : 'Uncheck the option';
    case 'press':
      return `Press ${e.value ?? 'a key'}`;
    case 'hover':
      return name ? `Hover over ${name}` : 'Hover';
    case 'setInputFiles':
      return 'Upload a file';
    default:
      return name ? `${e.action} ${name}` : String(e.action);
  }
}

function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] ?? '';
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** Caption + zoom suggestions without an LLM. Used when no Claude credentials are available. */
export function heuristicBeats(events: RecordedEvent[]): Beat[] {
  const items = events.filter(e => isInteraction(e) && e.ok !== false && !(e.type === 'assert' && e.isNot));
  const beats: Beat[] = [];
  let firstNavigate = true;
  for (let i = 0; i < items.length; i++) {
    const e = items[i];
    if (e.type === 'navigate') {
      if (!firstNavigate) beats.push({ eventIds: [e.id!], caption: describeEvent(e), importance: 'low' });
      firstNavigate = false;
      continue;
    }
    if (e.type === 'action' && ['fill', 'pressSequentially', 'type'].includes(e.action!)) {
      const group = [e];
      while (items[i + 1]?.type === 'action' && ['fill', 'pressSequentially', 'type'].includes(items[i + 1].action!)) group.push(items[++i]);
      const names = group.map(g => targetName(g)).filter((n): n is string => !!n);
      const caption = group.length === 1 ? describeEvent(e) : `Fill in ${joinNames(names.map(lowerFirst))}`;
      beats.push({ eventIds: group.map(g => g.id!), caption, importance: 'normal' });
      continue;
    }
    if (e.type === 'assert') {
      const group = [e];
      while (items[i + 1]?.type === 'assert') group.push(items[++i]);
      const lead = group.find(g => g.expected) ?? group[0];
      beats.push({ eventIds: group.map(g => g.id!), caption: describeEvent(lead), importance: 'normal' });
      continue;
    }
    let importance: Importance = 'normal';
    const name = targetName(e) ?? '';
    if (e.action === 'selectOption') importance = 'high';
    else if (['click', 'tap', 'dblclick'].includes(e.action!) && PRIMARY_ACTION.test(name)) importance = 'high';
    else if (e.action === 'hover') importance = 'low';
    beats.push({ eventIds: [e.id!], caption: describeEvent(e), importance });
  }
  const lastAssert = [...beats].reverse().find(b => items.find(e => e.id === b.eventIds[0])?.type === 'assert');
  if (lastAssert) lastAssert.importance = 'high';
  return beats;
}

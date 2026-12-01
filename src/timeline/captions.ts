import { z } from 'zod';
import { redact } from '../analyze/files.js';
import { AIUnavailableError, generateStructured } from '../ai/client.js';
import type { ProviderInfo } from '../ai/provider.js';
import { describeEvent, heuristicBeats, isInteraction, targetName } from './heuristics.js';
import type { Beat, RecordedEvent } from './types.js';

const CaptionPlan = z.object({
  title: z.string().describe('Short title for the intro card, e.g. "Create a support ticket"'),
  beats: z.array(
    z.object({
      eventIds: z.array(z.string()),
      caption: z.string().describe('On-screen caption. Empty string for incidental events that need no caption.'),
      importance: z.enum(['high', 'normal', 'low']),
    }),
  ),
});

const SYSTEM = `You write on-screen captions for short product demo videos that are recorded from automated browser tests.

Rules:
- Captions explain the purpose of an interaction from the user's point of view, not the mechanics. Write "Start a new support ticket", not "Click the New ticket button".
- Keep each caption under 9 words, sentence case, no trailing period unless it is a full sentence.
- Group consecutive events that form one intent (e.g. filling several fields of one form) into a single beat.
- Every event id may appear in at most one beat. Keep beats in chronological order.
- Only describe what actually happened. Never claim a result that the events do not show as successful (ok: true).
- importance "high" marks the moments worth a zoom: the action that triggers the demonstrated outcome (e.g. submit/create/save), important choices, and the beat showing the final result. Use it for those, but not for routine steps such as filling ordinary fields.
- importance "low" with an empty caption is right for boilerplate such as the initial page load.
- Do not reveal values that look like secrets or passwords.`;

export interface CaptionContext {
  title: string;
  source: string | null;
  planSummary: string | null;
}

function compactEvents(events: RecordedEvent[]) {
  return events.filter(isInteraction).map(e => ({
    id: e.id,
    kind: e.type === 'action' ? e.action : e.type,
    target: targetName(e),
    role: e.element?.role ?? null,
    locator: e.locator ?? null,
    value: e.element?.password ? '[hidden]' : (e.value ?? e.expected ?? null),
    url: e.type === 'navigate' ? e.url : undefined,
    ok: e.ok !== false,
    heuristic: describeEvent(e),
  }));
}

export async function aiBeats(events: RecordedEvent[], ctx: CaptionContext, provider: ProviderInfo): Promise<{ title: string; beats: Beat[] }> {
  const compact = compactEvents(events);
  const prompt = [
    `Demo: ${ctx.title}`,
    ctx.planSummary ? `Plan summary: ${ctx.planSummary}` : '',
    ctx.source ? `Test source:\n\`\`\`ts\n${redact(ctx.source)}\n\`\`\`` : '',
    `Recorded events (chronological):\n${JSON.stringify(compact, null, 1)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const out = await generateStructured({ provider, system: SYSTEM, prompt, schema: CaptionPlan, effort: 'medium' });
  const known = new Map(compact.map(e => [e.id!, e]));
  const used = new Set<string>();
  const beats: Beat[] = [];
  for (const b of out.beats) {
    const ids = b.eventIds.filter(id => known.has(id) && !used.has(id));
    if (!ids.length) continue;
    ids.forEach(id => used.add(id));
    const anyFailed = ids.some(id => !known.get(id)!.ok);
    beats.push({ eventIds: ids, caption: anyFailed ? '' : b.caption, importance: anyFailed ? 'low' : b.importance });
  }
  return { title: out.title || ctx.title, beats };
}

export async function generateBeats(events: RecordedEvent[], ctx: CaptionContext, provider: ProviderInfo, useAI: boolean) {
  if (useAI) {
    try {
      return { ...(await aiBeats(events, ctx, provider)), ai: true as const, warning: null };
    } catch (e) {
      const reason = e instanceof AIUnavailableError ? e.message : `AI captions failed: ${(e as Error).message}`;
      return { title: ctx.title, beats: heuristicBeats(events), ai: false as const, warning: `${reason} Using built-in captions instead.` };
    }
  }
  return { title: ctx.title, beats: heuristicBeats(events), ai: false as const, warning: null };
}

import { z } from 'zod';

export const ACTIONS = ['navigate', 'click', 'fill', 'select', 'check', 'uncheck', 'hover', 'press', 'wait', 'expectVisible', 'expectText', 'expectUrl'] as const;

export const TargetSchema = z.object({
  role: z.string().nullable().describe('ARIA role, e.g. button, link, textbox, combobox, dialog, row'),
  name: z.string().nullable().describe('Accessible name used with role'),
  label: z.string().nullable(),
  placeholder: z.string().nullable(),
  text: z.string().nullable(),
  testId: z.string().nullable(),
  exact: z.boolean().nullable(),
  nth: z.number().int().nullable(),
});

export const StepSchema = z.object({
  id: z.string().describe('step_001, step_002, …'),
  description: z.string(),
  action: z.enum(ACTIONS),
  target: TargetSchema.nullable(),
  url: z.string().nullable().describe('For navigate (path relative to the base URL) and expectUrl (substring)'),
  value: z.string().nullable().describe('Text for fill/expectText, option label for select, milliseconds for wait'),
  key: z.string().nullable().describe('Key for press, e.g. Enter'),
  expectedResult: z.string().nullable(),
  caption: z.string().describe('On-screen caption explaining the purpose, under 9 words'),
  importance: z.enum(['high', 'normal', 'low']),
  destructive: z.boolean(),
});

export const PlanSchema = z.object({
  title: z.string(),
  summary: z.string(),
  steps: z.array(StepSchema),
  relevantFiles: z.array(z.string()),
  assumptions: z.array(z.string()),
});

export type Plan = z.infer<typeof PlanSchema>;
export type PlanStep = z.infer<typeof StepSchema>;
export type Target = z.infer<typeof TargetSchema>;

const NEEDS_TARGET = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'hover', 'expectVisible', 'expectText']);

export function validatePlan(plan: Plan, allowedOrigins: string[]): string[] {
  const problems: string[] = [];
  if (!plan.steps.length) problems.push('The plan has no steps.');
  const ids = new Set<string>();
  for (const s of plan.steps) {
    if (ids.has(s.id)) problems.push(`Duplicate step id ${s.id}.`);
    ids.add(s.id);
    const t = s.target;
    if (NEEDS_TARGET.has(s.action) && !(t && (t.role || t.label || t.placeholder || t.text || t.testId)))
      problems.push(`${s.id} (${s.action}) needs a target with role, label, placeholder, text or testId.`);
    if (s.action === 'navigate') {
      if (!s.url) problems.push(`${s.id} (navigate) needs a url.`);
      else if (/^[a-z]+:\/\//i.test(s.url)) {
        const origin = new URL(s.url).origin;
        if (!allowedOrigins.includes(origin)) problems.push(`${s.id} navigates to ${origin}, which is not an approved destination.`);
      }
    }
    if ((s.action === 'fill' || s.action === 'select' || s.action === 'expectText') && s.value == null) problems.push(`${s.id} (${s.action}) needs a value.`);
    if (s.action === 'expectUrl' && !s.url) problems.push(`${s.id} (expectUrl) needs a url.`);
  }
  if (!plan.steps.some(s => s.action.startsWith('expect'))) problems.push('The plan must verify its outcome with at least one expect step.');
  return problems;
}

export function describeTarget(t: Target | null) {
  if (!t) return '';
  if (t.testId) return `[data-testid=${t.testId}]`;
  if (t.role) return `${t.role}${t.name ? ` "${t.name}"` : ''}`;
  if (t.label) return `field "${t.label}"`;
  if (t.placeholder) return `placeholder "${t.placeholder}"`;
  if (t.text) return `text "${t.text}"`;
  return '';
}

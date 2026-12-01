import { relevantFiles, type ContextFile } from '../analyze/context.js';
import type { ProjectIndex } from '../analyze/index.js';
import { generateStructured } from '../ai/client.js';
import type { ProviderInfo } from '../ai/provider.js';
import { redact } from '../analyze/files.js';
import { ACTIONS, PlanSchema, validatePlan, type Plan } from './schema.js';

const SYSTEM = `You are the planning engine of Showcase, a tool that turns a web app's codebase into polished demo videos.

Given a request to demonstrate a feature, plus context gathered from the project's source code, you produce a structured browser execution plan. A fixed Playwright interpreter executes the plan; it supports only these actions: ${ACTIONS.join(', ')}.

How to write steps:
- Start with a navigate step whose url is a path relative to the app's base URL (e.g. "/" or "/tickets"). Never navigate to another origin.
- Prefer targets with role + name (button, link, textbox, combobox, checkbox, dialog, heading, row, tab, menuitem). Use label for form fields, then placeholder, text, or testId. Copy visible strings exactly as they appear in the source code.
- fill uses value; select uses value = the visible option label; press uses key; wait uses value = milliseconds (rarely needed: the interpreter auto-waits).
- End with verification: expectVisible / expectText / expectUrl that proves the demonstrated outcome happened.
- Use realistic, friendly demo data (names, emails, titles). Never use real-looking secrets.
- If the flow needs login and no test credentials are visible in the context, use the placeholders {{env.SHOWCASE_USER}} and {{env.SHOWCASE_PASSWORD}} and say so in assumptions.
- Mark steps that delete data, cancel or revoke things, send real messages, or are otherwise irreversible with destructive: true.
- caption: explain the purpose from the user's point of view in under 9 words ("Set the ticket priority to High"), not the mechanics ("Click the dropdown").
- importance: "high" for the few moments worth zooming into (the key action, an important choice, the final result) - about one in three steps at most; "low" for setup such as the first navigation.
- Keep plans focused: typically 4-15 steps.
- relevantFiles: the source files you relied on. assumptions: anything you had to guess.`;

function projectSummary(index: ProjectIndex, baseURL: string | null) {
  const routes = index.routes.slice(0, 60).map(r => `${r.path}  (${r.file})`).join('\n');
  const tests = index.tests.slice(0, 60).map(t => `${t.fullTitle}  (${t.file}:${t.line})`).join('\n');
  return [
    `Frameworks: ${index.frameworks.join(', ') || 'unknown'}`,
    `Base URL: ${baseURL ?? '(from Playwright config)'}`,
    routes ? `Routes:\n${routes}` : 'Routes: none discovered',
    tests ? `Existing Playwright tests:\n${tests}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function filesBlock(files: ContextFile[]) {
  return files.map(f => `--- ${f.path} ---\n${f.content}`).join('\n\n');
}

export interface PlanRequest {
  request: string;
  index: ProjectIndex;
  root: string;
  baseURL: string | null;
  allowedOrigins: string[];
  provider: ProviderInfo;
}

export async function generatePlan(req: PlanRequest): Promise<{ plan: Plan; files: ContextFile[] }> {
  const files = relevantFiles(req.root, req.index, req.request);
  const prompt = [
    `Request: ${req.request}`,
    projectSummary(req.index, req.baseURL),
    files.length ? `Relevant source files:\n\n${filesBlock(files)}` : 'No source files matched the request; infer from routes and tests.',
  ].join('\n\n');
  let plan = await generateStructured({ provider: req.provider, system: SYSTEM, prompt, schema: PlanSchema, effort: 'high' });
  const problems = validatePlan(plan, req.allowedOrigins);
  if (problems.length) {
    plan = await generateStructured({
      provider: req.provider,
      system: SYSTEM,
      schema: PlanSchema,
      effort: 'high',
      prompt: `${prompt}\n\nYour previous plan:\n${JSON.stringify(plan, null, 1)}\n\nIt has these problems:\n- ${problems.join('\n- ')}\n\nReturn a corrected plan.`,
    });
  }
  return { plan, files };
}

export interface FailureInfo {
  stepId: string | null;
  error: string;
  url: string | null;
  aria: string | null;
}

export async function repairPlan(req: PlanRequest, plan: Plan, failure: FailureInfo): Promise<Plan> {
  const files = relevantFiles(req.root, req.index, req.request + ' ' + plan.title, 40_000);
  const prompt = [
    `Request: ${req.request}`,
    projectSummary(req.index, req.baseURL),
    files.length ? `Relevant source files:\n\n${filesBlock(files)}` : '',
    `This plan was executed:\n${JSON.stringify(plan, null, 1)}`,
    `It failed${failure.stepId ? ` at ${failure.stepId}` : ''}${failure.url ? ` on ${failure.url}` : ''}:\n${redact(failure.error).slice(0, 3000)}`,
    failure.aria ? `Accessibility snapshot of the page when it failed:\n${redact(failure.aria).slice(0, 20000)}` : '',
    'Return a corrected full plan. Use the accessibility snapshot to pick exact roles and names. Keep the steps that already worked unless they caused the failure.',
  ]
    .filter(Boolean)
    .join('\n\n');
  return generateStructured({ provider: req.provider, system: SYSTEM, prompt, schema: PlanSchema, effort: 'high' });
}

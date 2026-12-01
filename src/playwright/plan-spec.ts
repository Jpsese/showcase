/**
 * The fixed interpreter that executes approved plans. AI output only ever reaches the browser
 * as data (plan.json) interpreted by this template — never as generated code.
 */
export const PLAN_SPEC = String.raw`import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const plan = JSON.parse(fs.readFileSync(process.env.SHOWCASE_PLAN_FILE, 'utf8'));
const allowedOrigins = JSON.parse(process.env.SHOWCASE_ALLOWED_ORIGINS || '[]');
const hooks = globalThis.__showcase || { step() {}, mask() {} };

function resolveValue(value) {
  if (value == null) return value;
  return String(value).replace(/\{\{\s*env\.([A-Za-z0-9_]+)\s*\}\}/g, (_, name) => {
    const v = process.env[name];
    if (v === undefined) throw new Error('Plan references environment variable ' + name + ', which is not set.');
    hooks.mask(v);
    return v;
  });
}

function locate(page, t) {
  if (!t) throw new Error('This step needs a target element.');
  const exact = t.exact ?? undefined;
  let loc;
  if (t.testId) loc = page.getByTestId(t.testId);
  else if (t.role) loc = page.getByRole(t.role, t.name ? { name: t.name, exact } : {});
  else if (t.label) loc = page.getByLabel(t.label, { exact });
  else if (t.placeholder) loc = page.getByPlaceholder(t.placeholder, { exact });
  else if (t.text) loc = page.getByText(t.text, { exact }).first();
  else throw new Error('Target has no usable locator fields: ' + JSON.stringify(t));
  if (typeof t.nth === 'number') loc = loc.nth(t.nth);
  return loc;
}

function checkDestination(url, baseURL) {
  const resolved = new URL(url, baseURL || undefined);
  if (allowedOrigins.length && !allowedOrigins.includes(resolved.origin))
    throw new Error('Navigation to ' + resolved.origin + ' is not an approved destination (allowed: ' + allowedOrigins.join(', ') + ').');
  return resolved.href;
}

async function runStep(page, step, baseURL) {
  const value = resolveValue(step.value);
  switch (step.action) {
    case 'navigate': return page.goto(checkDestination(step.url || '/', baseURL));
    case 'click': return locate(page, step.target).click();
    case 'fill': return locate(page, step.target).fill(value ?? '');
    case 'select': return locate(page, step.target).selectOption(value ?? '');
    case 'check': return locate(page, step.target).check();
    case 'uncheck': return locate(page, step.target).uncheck();
    case 'hover': return locate(page, step.target).hover();
    case 'press': return step.target ? locate(page, step.target).press(step.key || 'Enter') : page.keyboard.press(step.key || 'Enter');
    case 'wait': return page.waitForTimeout(Math.min(Number(value) || 1000, 10000));
    case 'expectVisible': return expect(locate(page, step.target)).toBeVisible();
    case 'expectText': return expect(locate(page, step.target)).toContainText(value ?? '');
    case 'expectUrl': return expect(page).toHaveURL(new RegExp((step.url || '').replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')));
    default: throw new Error('Unsupported action: ' + step.action);
  }
}

test(plan.title, async ({ page, baseURL }) => {
  test.setTimeout(5 * 60 * 1000);
  for (const step of plan.steps) {
    hooks.step(step);
    await test.step(step.id + ': ' + step.description, () => runStep(page, step, baseURL));
  }
  hooks.step({ id: '__end__' });
});
`;

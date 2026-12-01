import fs from 'node:fs';
import pc from 'picocolors';
import { ask, interactive, openInEditor, readJSON, writeJSON } from '../util.js';
import { describeTarget, PlanSchema, validatePlan, type Plan, type PlanStep } from './schema.js';

function stepLine(s: PlanStep, i: number) {
  const target = describeTarget(s.target);
  const detail =
    s.action === 'navigate' || s.action === 'expectUrl'
      ? s.url
      : [target, s.value != null ? `= "${s.value}"` : '', s.key ? `[${s.key}]` : ''].filter(Boolean).join(' ');
  const marks = [s.importance === 'high' ? pc.yellow('★ zoom') : '', s.destructive ? pc.red('⚠ destructive') : ''].filter(Boolean).join(' ');
  return `${pc.dim(String(i + 1).padStart(2) + '.')} ${s.description}\n     ${pc.cyan(s.action)} ${pc.dim(detail ?? '')} ${marks}\n     ${pc.dim('caption:')} ${pc.italic(s.caption)}`;
}

export function printPlan(plan: Plan) {
  console.log();
  console.log(pc.bold(`Demo: ${plan.title}`));
  if (plan.summary) console.log(pc.dim(plan.summary));
  console.log();
  plan.steps.forEach((s, i) => console.log(stepLine(s, i)));
  console.log();
  const high = plan.steps.filter(s => s.importance === 'high').length;
  console.log(`${plan.steps.length} steps · ${high} highlighted moments`);
  if (plan.assumptions.length) {
    console.log(pc.dim('Assumptions:'));
    for (const a of plan.assumptions) console.log(pc.dim(`  - ${a}`));
  }
  console.log();
}

export type ReviewDecision = 'run' | 'save' | 'quit';

/** Shows the plan and lets the user run it, edit it in $EDITOR, or save it for later. */
export async function reviewPlan(file: string, allowedOrigins: string[], opts: { autoApprove: boolean; allowDestructive?: boolean }): Promise<ReviewDecision> {
  const { autoApprove, allowDestructive = false } = opts;
  while (true) {
    const plan = readJSON<Plan>(file);
    printPlan(plan);
    const parsed = PlanSchema.safeParse(plan);
    const problems = parsed.success ? validatePlan(parsed.data, allowedOrigins) : parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`);
    if (problems.length) {
      console.log(pc.red('This plan has problems:'));
      for (const p of problems) console.log(pc.red(`  - ${p}`));
      if (autoApprove) return 'quit';
    }
    const destructive = plan.steps.filter(s => s.destructive);
    if (autoApprove && !problems.length && (!destructive.length || allowDestructive)) return 'run';
    if (!interactive()) {
      if (destructive.length && !problems.length) console.log(pc.red(`Steps ${destructive.map(s => s.id).join(', ')} are destructive. Plan saved; once approved, run it with --yes --allow-destructive.`));
      else if (!problems.length) console.log(pc.yellow('Plan saved. Re-run with --yes to execute it non-interactively.'));
      return 'save';
    }
    if (autoApprove && destructive.length) console.log(pc.red('Destructive steps need interactive approval (or --allow-destructive).'));

    const answer = (await ask(`${pc.bold('Run this plan?')} ${pc.dim('[Y]es / [e]dit / [s]ave for later / [q]uit')} `)).toLowerCase();
    if (answer === 'e' || answer === 'edit') {
      await openInEditor(file);
      continue;
    }
    if (answer === 's' || answer === 'save') return 'save';
    if (answer === 'q' || answer === 'quit' || answer === 'n' || answer === 'no') return 'quit';
    if (problems.length) {
      console.log(pc.red('Fix the problems first (choose "e" to edit).'));
      continue;
    }
    if (destructive.length) {
      console.log(pc.red(`Steps ${destructive.map(s => s.id).join(', ')} are marked destructive.`));
      const confirm = await ask(`Type ${pc.bold('yes')} to run them against ${pc.bold('this environment')}: `);
      if (confirm !== 'yes') continue;
    }
    return 'run';
  }
}

export function savePlan(file: string, plan: Plan) {
  writeJSON(file, plan);
}

export const planExists = (file: string) => fs.existsSync(file);

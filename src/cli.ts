#!/usr/bin/env node
import { Command } from 'commander';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import pc from 'picocolors';
import { relevantFiles } from './analyze/context.js';
import { analyze, type ProjectIndex } from './analyze/index.js';
import { AIUnavailableError } from './ai/client.js';
import { describeProvider, resolveProvider } from './ai/provider.js';
import { DEFAULT_CONFIG, findRoot, loadWorkspace, saveConfig, type ShowcaseConfig, type Workspace } from './config.js';
import { detectProject, GITIGNORE } from './init.js';
import { allowedOrigins, exportDemo, runDemo } from './pipeline.js';
import { resolvePlaywright } from './playwright/env.js';
import { matchTests, pickProject, type DiscoveredTest } from './playwright/tests.js';
import { generatePlan } from './plan/planner.js';
import { reviewPlan, savePlan } from './plan/review.js';
import { PlanSchema } from './plan/schema.js';
import { z } from 'zod';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ffmpegPath } from './render/render.js';
import { createDemo, listDemos, loadDemo, planFile, timelineFile } from './store.js';
import { ask, interactive, log, openInEditor, readJSON, readJSONIfExists, run, UserError } from './util.js';

const program = new Command();
const pkg = createRequire(import.meta.url)('../package.json') as { version: string };
program.name('showcase').description('From code to polished demos.').version(pkg.version);

function printAnalysis(index: ProjectIndex) {
  log.info(`${pc.dim('Framework:')} ${index.frameworks.join(', ') || 'unknown'}`);
  log.info(`${pc.dim('Browser automation:')} Playwright ${index.playwright.version} ${pc.dim(index.playwright.source === 'bundled' ? '(bundled with Showcase)' : `(${index.playwright.config ?? 'no config'})`)}`);
  log.info(`${pc.dim('Routes:')} ${index.routes.length}  ${pc.dim('Components:')} ${index.components.length}  ${pc.dim('Playwright tests:')} ${index.tests.length}`);
  if (index.testListingError) log.warn(`Could not list tests via Playwright: ${index.testListingError.split('\n')[0]}`);
}

async function ensureIndex(ws: Workspace, withTests = true) {
  return analyze(ws, { withTests });
}

program
  .command('init')
  .description('Set up Showcase in the current project')
  .option('--base-url <url>', 'URL where the app runs, e.g. http://localhost:3000')
  .option('--start <command>', 'Command that starts the app (used when Playwright has no webServer)')
  .action(async opts => {
    const root = findRoot() ?? process.cwd();
    const dir = path.join(root, '.showcase');
    const existing = readJSONIfExists<Partial<ShowcaseConfig>>(path.join(dir, 'config.json'));
    const d = detectProject(root);
    const config: Partial<ShowcaseConfig> = {
      ...existing,
      baseURL: opts.baseUrl ?? existing?.baseURL ?? d.baseURL,
      startCommand: opts.start ?? existing?.startCommand ?? d.startCommand,
      playwrightConfig: existing?.playwrightConfig ?? d.playwrightConfig,
    };
    fs.mkdirSync(dir, { recursive: true });
    saveConfig(dir, config);
    if (!fs.existsSync(path.join(dir, '.gitignore'))) fs.writeFileSync(path.join(dir, '.gitignore'), GITIGNORE);
    console.log(pc.bold('\nShowcase\n'));
    log.ok(`${existing ? 'Updated' : 'Created'} ${path.relative(process.cwd(), path.join(dir, 'config.json')) || '.showcase/config.json'}`);
    log.info(`${pc.dim('App URL:')} ${config.baseURL ?? pc.yellow('unknown — set "baseURL" in .showcase/config.json')}`);
    if (d.hasWebServer) log.info(`${pc.dim('App startup:')} handled by your Playwright webServer`);
    else log.info(`${pc.dim('App startup:')} ${config.startCommand ?? pc.yellow('start the app yourself, or set "startCommand"')}`);
    log.step('Analyzing your codebase…');
    const ws = loadWorkspace(root);
    printAnalysis(await ensureIndex(ws));
    console.log(`\nNext: ${pc.cyan('showcase create "Demonstrate …"')} or ${pc.cyan('showcase create --test "<test title>"')}`);
  });

program
  .command('analyze')
  .description('Scan the codebase: framework, routes, components and Playwright tests')
  .option('--json', 'Print the index as JSON')
  .action(async opts => {
    const ws = loadWorkspace();
    const index = await ensureIndex(ws);
    if (opts.json) return console.log(JSON.stringify({ ...index, files: undefined }, null, 2));
    printAnalysis(index);
    if (index.routes.length) {
      console.log(pc.dim('\nRoutes'));
      for (const r of index.routes.slice(0, 25)) console.log(`  ${r.path} ${pc.dim(r.file)}`);
    }
    if (index.tests.length) {
      console.log(pc.dim('\nTests'));
      for (const t of index.tests.slice(0, 40)) console.log(`  ${t.fullTitle} ${pc.dim(`${t.file}:${t.line}`)}`);
    }
  });

async function chooseTest(matches: DiscoveredTest[], query: string): Promise<DiscoveredTest> {
  if (matches.length === 1) return matches[0];
  console.log(`Several tests match "${query}":`);
  matches.slice(0, 15).forEach((t, i) => console.log(`  ${pc.cyan(String(i + 1))}. ${t.fullTitle} ${pc.dim(`${t.file}:${t.line}`)}`));
  if (!interactive()) throw new UserError(`Several tests match "${query}". Pass one as file:line, e.g. --test ${matches[0].file}:${matches[0].line}`);
  const pick = Number(await ask('Which one? '));
  if (!pick || pick < 1 || pick > Math.min(15, matches.length)) throw new UserError('No test selected.');
  return matches[pick - 1];
}

program
  .command('create')
  .description('Create a demo from a description or an existing Playwright test')
  .argument('[description...]', 'What to demonstrate, e.g. "Demonstrate how to create a support ticket"')
  .option('-t, --test <title>', 'Record an existing Playwright test (title, part of it, or file:line)')
  .option('-p, --plan <file>', 'Use a plan JSON you wrote (see `showcase plan-schema`) instead of generating one')
  .option('-n, --name <name>', 'Demo name')
  .option('--no-run', 'Only create the demo; record it later with `showcase run`')
  .option('-y, --yes', 'Approve the plan without asking (destructive steps still ask)')
  .option('--allow-destructive', 'With --yes, also run steps marked destructive')
  .option('--headed', 'Show the browser while recording')
  .option('--no-ai', 'Use built-in captions instead of Claude (test demos only)')
  .option('--no-captions', 'Do not burn captions into the video')
  .action(async (words: string[], opts) => {
    const ws = loadWorkspace();
    const description = words.join(' ').trim();
    console.log(pc.bold('\nShowcase\n'));
    log.step('Analyzing your codebase…');
    const index = await ensureIndex(ws);
    printAnalysis(index);
    const runOpts = { headed: opts.headed, ai: opts.ai, yes: !!opts.yes, captions: opts.captions, allowDestructive: !!opts.allowDestructive };

    if (opts.test) {
      const matches = matchTests(index.tests, opts.test);
      if (!matches.length) throw new UserError(`No Playwright test matches "${opts.test}". Run \`showcase analyze\` to list tests.`);
      const test = await chooseTest(matches, opts.test);
      const demo = createDemo(
        ws,
        opts.name ?? test.title.replace(/^should\s+/i, '').replace(/^\w/, c => c.toUpperCase()),
        { type: 'test', title: test.fullTitle, file: test.file, line: test.line, project: pickProject(test.projects, ws.config.project) },
        index.primaryFramework,
      );
      log.ok(`Demo ${pc.bold(demo.id)} uses test ${pc.dim(`${test.file}:${test.line}`)} ${pc.dim('(the test file is not modified)')}`);
      if (opts.run === false) return log.info(`Record it with ${pc.cyan(`showcase run ${demo.id}`)}`);
      const out = await runDemo(ws, demo.id, runOpts);
      process.exitCode = out ? 0 : 1;
      return;
    }

    if (opts.plan) {
      const source = path.resolve(opts.plan);
      if (!fs.existsSync(source)) throw new UserError(`Plan file not found: ${opts.plan}`);
      const parsed = PlanSchema.safeParse(readJSON(source));
      if (!parsed.success) throw new UserError(`Plan does not match the schema:\n${parsed.error.issues.map(i => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`);
      const demo = createDemo(ws, opts.name ?? parsed.data.title, { type: 'prompt', prompt: description || parsed.data.summary || parsed.data.title }, index.primaryFramework);
      savePlan(planFile(ws, demo.id), parsed.data);
      log.ok(`Demo ${pc.bold(demo.id)} created from ${source}`);
      const decision = await reviewPlan(planFile(ws, demo.id), allowedOrigins(ws), { autoApprove: !!opts.yes, allowDestructive: !!opts.allowDestructive });
      if (decision !== 'run' || opts.run === false) return log.info(`Record it with ${pc.cyan(`showcase run ${demo.id}`)}`);
      const out = await runDemo(ws, demo.id, runOpts);
      process.exitCode = out ? 0 : 1;
      return;
    }

    if (!description) throw new UserError('Describe what to demonstrate, or pass --test "<test title>" or --plan <file>.');
    const related = relevantFiles(ws.root, index, description, 30_000);
    const comps = [...new Set(related.flatMap(f => index.files[f.path]?.components ?? []))].slice(0, 6);
    if (comps.length) {
      console.log(pc.dim('\nRelevant components:'));
      for (const c of comps) console.log(`  - ${c}`);
    }
    log.step('Generating demo plan with Claude…');
    let plan;
    try {
      ({ plan } = await generatePlan({ request: description, index, root: ws.root, baseURL: ws.config.baseURL, allowedOrigins: allowedOrigins(ws), provider: resolveProvider(ws.config) }));
    } catch (e) {
      if (e instanceof AIUnavailableError) throw new UserError(`${e.message}\nAI planning needs Claude. You can still record existing tests: showcase create --test "<title>"`);
      throw e;
    }
    const demo = createDemo(ws, opts.name ?? plan.title, { type: 'prompt', prompt: description }, index.primaryFramework);
    savePlan(planFile(ws, demo.id), plan);
    log.ok(`Plan saved to ${path.relative(process.cwd(), planFile(ws, demo.id))}`);
    const decision = await reviewPlan(planFile(ws, demo.id), allowedOrigins(ws), { autoApprove: !!opts.yes, allowDestructive: !!opts.allowDestructive });
    if (decision === 'quit') return log.info(`Plan kept. Edit with ${pc.cyan(`showcase edit ${demo.id} --plan`)}, record with ${pc.cyan(`showcase run ${demo.id}`)}.`);
    if (decision === 'save' || opts.run === false) return log.info(`Record it later with ${pc.cyan(`showcase run ${demo.id}`)}`);
    const out = await runDemo(ws, demo.id, runOpts);
    process.exitCode = out ? 0 : 1;
  });

program
  .command('run')
  .description('Execute and record a demo, then export the video')
  .argument('<demo-id>')
  .option('--headed', 'Show the browser while recording')
  .option('-y, --yes', 'Accept plan repairs without asking')
  .option('--allow-destructive', 'With --yes, also run repaired plans that contain destructive steps')
  .option('--no-ai', 'Use built-in captions instead of Claude')
  .option('--no-captions', 'Do not burn captions into the video')
  .action(async (id: string, opts) => {
    const ws = loadWorkspace();
    const out = await runDemo(ws, id, { headed: opts.headed, ai: opts.ai, yes: !!opts.yes, captions: opts.captions, allowDestructive: !!opts.allowDestructive });
    process.exitCode = out ? 0 : 1;
  });

program
  .command('edit')
  .description('Edit a demo’s timeline (captions, zooms) or plan, then re-export')
  .argument('<demo-id>')
  .option('--plan', 'Edit the execution plan instead of the timeline')
  .action(async (id: string, opts) => {
    const ws = loadWorkspace();
    const demo = loadDemo(ws, id);
    if (opts.plan) {
      if (demo.source.type !== 'prompt') throw new UserError('This demo records an existing test; edit the test or its timeline instead.');
      await openInEditor(planFile(ws, demo.id));
      return log.info(`Record the updated plan with ${pc.cyan(`showcase run ${demo.id}`)}`);
    }
    const tf = timelineFile(ws, demo.id);
    if (!fs.existsSync(tf)) throw new UserError(`No timeline yet. Run \`showcase run ${demo.id}\` first.`);
    await openInEditor(tf);
    const again = (await ask('Re-export the video now? [Y/n] ', 'n')).toLowerCase();
    if (again !== 'n') await exportDemo(ws, demo.id, { captions: true });
  });

program
  .command('export')
  .description('Render the demo timeline to MP4 (plus .srt/.vtt captions)')
  .argument('<demo-id>')
  .option('--no-captions', 'Export without burned-in captions')
  .option('-o, --out <file>', 'Output file')
  .action(async (id: string, opts) => {
    const ws = loadWorkspace();
    await exportDemo(ws, id, { captions: opts.captions, out: opts.out });
  });

program
  .command('list')
  .description('List demos in this project')
  .action(() => {
    const ws = loadWorkspace();
    const demos = listDemos(ws);
    if (!demos.length) return log.info('No demos yet. Create one with `showcase create`.');
    for (const d of demos) {
      const status = { draft: pc.dim, recorded: pc.cyan, exported: pc.green, failed: pc.red }[d.status](d.status.padEnd(8));
      const src = d.source.type === 'test' ? `test: ${d.source.title}` : `prompt: ${d.source.prompt}`;
      console.log(`${pc.bold(d.id.padEnd(32))} ${status} ${pc.dim(src.slice(0, 70))}`);
      if (d.lastExport) console.log(`${' '.repeat(33)}${pc.dim(path.relative(process.cwd(), d.lastExport))}`);
    }
  });

program
  .command('plan-schema')
  .description('Print the JSON Schema for plan files used with `create --plan`')
  .action(() => console.log(JSON.stringify(z.toJSONSchema(PlanSchema), null, 2)));

program
  .command('install-skill')
  .description('Install the Showcase skill for Claude Code (~/.claude/skills/showcase)')
  .action(() => {
    const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'showcase');
    const target = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'skills', 'showcase');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target) || fs.lstatSync(target, { throwIfNoEntry: false })) {
      const isOurLink = fs.lstatSync(target).isSymbolicLink() && fs.realpathSync(target) === fs.realpathSync(source);
      if (isOurLink) return log.ok(`Skill already installed at ${target}`);
      throw new UserError(`${target} already exists. Remove it first if you want to replace it.`);
    }
    fs.symlinkSync(source, target, 'dir');
    log.ok(`Linked ${target} → ${source}`);
    log.info('Restart Claude Code, then ask it to "make a demo of …" in any project.');
  });

program
  .command('doctor')
  .description('Check that Showcase can record and render in this project')
  .option('--install-browsers', 'Install the Chromium build Playwright needs')
  .action(async opts => {
    let ok = true;
    const major = +process.versions.node.split('.')[0];
    if (major >= 20) log.ok(`Node ${process.versions.node}`);
    else (ok = false), log.error(`Node ${process.versions.node} — Showcase needs Node 20+`);
    try {
      const ff = ffmpegPath();
      const filters = (await run(ff, ['-hide_banner', '-filters'])).stdout;
      const missing = ['zoompan', 'ass', 'fade'].filter(f => !new RegExp(`\\s${f}\\s`).test(filters));
      if (missing.length) (ok = false), log.error(`ffmpeg at ${ff} lacks filters: ${missing.join(', ')}`);
      else log.ok(`ffmpeg ${pc.dim(ff)}`);
    } catch (e) {
      ok = false;
      log.error((e as Error).message);
    }
    const root = findRoot();
    const ws: Workspace = root ? loadWorkspace(root) : { root: process.cwd(), dir: path.join(process.cwd(), '.showcase'), config: DEFAULT_CONFIG };
    if (!root) log.warn('Not initialized here yet (run `showcase init`).');
    const env = resolvePlaywright(ws);
    log.ok(`Playwright ${env.version} ${pc.dim(env.source === 'bundled' ? '(bundled)' : env.packageDir)}${env.hasScreencast ? '' : pc.yellow(' — no screencast API, using recordVideo fallback (upgrade to ≥1.65 for sharper sync)')}`);
    if (opts.installBrowsers) {
      log.step('Installing Chromium…');
      await run(process.execPath, [env.cli, 'install', 'chromium'], { capture: false, cwd: ws.root });
    }
    try {
      const req = createRequire(path.join(env.packageDir, 'package.json'));
      const { chromium } = req('playwright-core');
      const browser = await chromium.launch();
      await browser.close();
      log.ok('Chromium launches');
    } catch (e) {
      ok = false;
      log.error(`Chromium failed to launch: ${String((e as Error).message).split('\n')[0]}`);
      log.info(`  Fix: ${pc.cyan('showcase doctor --install-browsers')}`);
    }
    const provider = resolveProvider(ws.config);
    if (provider.kind === 'anthropic' && provider.source === 'default')
      log.warn('No Claude credentials detected. AI planning is unavailable and captions use built-ins. Set ANTHROPIC_API_KEY or configure Bedrock.');
    else log.ok(`AI: ${describeProvider(provider)}`);
    if (root && ws.config.baseURL) log.ok(`App URL ${ws.config.baseURL}`);
    process.exitCode = ok ? 0 : 1;
  });

program.parseAsync().catch(e => {
  if (e instanceof UserError) log.error(e.message);
  else log.error(e?.stack ?? String(e));
  process.exitCode = 1;
});


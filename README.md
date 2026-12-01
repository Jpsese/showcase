# Showcase

From code to polished demos. Showcase runs a workflow in your web app with Playwright, records it, and exports an MP4 with smart zoom, a visible cursor with click ripples, and captions.

It works in two ways:

- **Reuse an existing Playwright test.** Your test file is never modified.
- **Describe a flow in plain English.** Claude plans the steps from your codebase, you review them, and Showcase runs them.

## Install

Pick one. Each puts a global `showcase` command on your PATH that works in any project.

```bash
# 1. Live link to this checkout (best while developing Showcase: rebuild with `npm run build`)
cd /path/to/showcase && npm install && npm link

# 2. Copy-install from a local path (re-run after pulling changes)
npm install -g /path/to/showcase

# 3. For teammates, from a git remote (`prepare` builds it on install)
npm install -g git+ssh://git@github.com/<org>/showcase.git
```

Requirements: Node 20+ and macOS for V1. ffmpeg is bundled. Run `showcase doctor` to check your setup, and `showcase doctor --install-browsers` if Chromium is missing.

## AI provider (no API key needed on Bedrock)

Showcase picks a provider automatically:

1. `"ai": { "provider": "anthropic" | "bedrock" }` in `.showcase/config.json`, or the `SHOWCASE_AI_PROVIDER` environment variable.
2. `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`, when set (optional).
3. **Amazon Bedrock** when `CLAUDE_CODE_USE_BEDROCK=1` is in the environment.
4. **Amazon Bedrock** from your Claude Code settings (`~/.claude/settings.json` → `env`). Only `CLAUDE_CODE_USE_BEDROCK`, `AWS_PROFILE`, `AWS_REGION` and the model keys are read.

On Bedrock, Showcase uses the Bedrock Mantle Messages API with the standard AWS credential chain, so AWS SSO profiles just work. If the session expires, it tells you to run `aws sso login --profile <profile>`. You can override the profile and region with `"ai": { "awsProfile": "...", "awsRegion": "..." }`. `showcase doctor` shows which provider and model it will use.

Without any credentials, test-based demos still work and use built-in captions.

## Use it from Claude Code

```bash
showcase install-skill      # links skills/showcase into ~/.claude/skills/showcase
```

Restart Claude Code, then ask it to "make a demo of how a user creates a ticket" in any project. The skill tells Claude Code to:

- reuse a matching Playwright test (`create --test`), or
- write the plan itself (`showcase plan-schema`, then `create --plan file.json`), or
- let Showcase plan the demo.

It also covers fixing failures from `diagnostics.md` and polishing `timeline.json`. Everything runs non-interactively. Showcase never auto-approves anything without `--yes`, and destructive steps additionally need `--allow-destructive`.

## Quick start

```bash
cd ~/code/my-app
showcase init                                   # detects framework, Playwright config, app URL
showcase create --test "should create a support ticket"
showcase create "Demonstrate how to create a support ticket"
```

The video lands in `.showcase/demos/<id>/exports/<id>.mp4`, next to `.srt` and `.vtt` caption files.

Try it on the bundled example:

```bash
cd examples/support-desk && npm install
showcase init
showcase create --test "should create a support ticket"
```

## Commands

| Command | What it does |
|---|---|
| `showcase init [--base-url URL] [--start CMD]` | Creates `.showcase/config.json` and indexes the codebase |
| `showcase analyze` | Re-indexes frameworks, routes, components and Playwright tests (incremental) |
| `showcase create --test "<title or file:line>"` | Records an existing test as a demo |
| `showcase create "<description>"` | Claude writes a plan → you review, edit or approve → record |
| `showcase run <id>` | Re-records a demo (for example after a UI change) and exports it |
| `showcase edit <id>` | Edits captions and zooms in `timeline.json`, then re-exports. Add `--plan` to edit the plan instead |
| `showcase export <id> [--no-captions] [-o file]` | Re-renders from the timeline without re-recording |
| `showcase list` | Lists demos and their status |
| `showcase doctor` | Checks Node, ffmpeg, Playwright, Chromium and credentials |

Useful flags: `--headed` shows the browser, `--no-ai` uses built-in captions, `-y` auto-approves plans, `--allow-destructive` (with `-y`) also runs steps flagged as destructive, and `create --plan <file>` uses a plan you wrote (`showcase plan-schema` prints the format).

## How it works

```
CLI ─► Codebase index ─► Claude planner ─► plan.json ─► fixed Playwright interpreter ┐
                                          existing test ───────────────────────────┤
                                                                                  ▼
                           Recorder (preload hooked into Playwright's worker process)
                           frames + element bounds + timestamps → events.jsonl
                                                                                  ▼
                           Timeline builder (captions, zooms) → timeline.json (editable)
                                                                                  ▼
                           Renderer (ffmpeg: zoompan camera, libass captions, H.264)
```

- **Codebase intelligence** (`src/analyze`) reads files through `git ls-files`, so it honors `.gitignore`. It never reads `.env*` or key files, and it redacts tokens before anything is sent to Claude. It detects Next.js app and pages routes, SvelteKit, React Router paths, components, UI strings and Playwright tests. The index is cached by mtime.
- **Planning** (`src/plan`) asks Claude for a schema-checked plan made of semantic locators (role and name, label, placeholder, text, testId). The plan is data only. A fixed interpreter (`src/playwright/plan-spec.ts`) executes it, so AI output never runs as code. Navigation is limited to `baseURL` plus `allowedHosts`. Steps flagged as destructive need you to type `yes`. Plans can use `{{env.NAME}}` for credentials; values are resolved at runtime, masked in metadata, and never sent to Claude.
- **Recording** (`src/instrument/preload.cts`) is loaded into Playwright workers with `NODE_OPTIONS=--require`. It attaches to Playwright's own client instrumentation, so existing tests run unchanged under a temporary wrapper config that inherits yours (baseURL, webServer, auth setup projects). For each action it records real DOM bounds, glides a cursor to the target, types text visibly, and adds short pauses so the video is watchable. Frames come from `page.screencast` (Playwright 1.65+) on the same clock as the events. Older Playwright versions fall back to `recordVideo`.
- **Failures** don't produce a misleading video. You get `diagnostics.md` with the failing step, the error and an accessibility snapshot. For AI plans, Claude can repair the plan from that snapshot and retry.
- **Timeline** (`src/timeline`) groups events into beats. Each beat gets a caption from Claude (purpose, not mechanics) or the built-in heuristics, and important beats get a zoom. Captions for failed steps are dropped.
- **Rendering** (`src/render`) builds an eased camera path with `zoompan`, adds an intro title card, captions and fades, and exports H.264 MP4 with SRT/VTT sidecars.

## Editing a demo

`showcase edit <id>` opens `timeline.json`. All times are in seconds:

```json
"captions": [{ "id": "c1", "start": 1.9, "end": 3.4, "text": "Start a new support ticket" }],
"zooms":    [{ "id": "z1", "start": 1.6, "end": 3.0, "scale": 1.8, "center": { "x": 1190, "y": 48 }, "transition": 0.6 }],
"intro":    { "text": "Create a support ticket", "duration": 1.8 }
```

Delete a zoom to remove it, change `scale` and `center` to reframe it, or set `"intro": null` to skip the title card. The `events` array lists when each interaction happened, so you can line up your edits. Then run `showcase export <id>`.

## Configuration (`.showcase/config.json`)

```json
{
  "baseURL": "http://localhost:3000",
  "startCommand": "npm run dev",
  "playwrightConfig": "playwright.config.ts",
  "project": null,
  "viewport": { "width": 1280, "height": 720 },
  "pace": { "beforeActionMs": 350, "afterActionMs": 700, "typing": true },
  "cursor": true,
  "video": { "maxWidth": 1920, "fps": 30, "title": true },
  "zoom": { "enabled": true, "minScale": 1.25, "maxScale": 1.8, "transition": 0.6 },
  "captions": { "enabled": true, "fontSize": null },
  "ai": { "provider": "auto", "model": "claude-opus-5-5", "awsProfile": null, "awsRegion": null },
  "allowedHosts": []
}
```

Everything is optional. `startCommand` is only used when your Playwright config has no `webServer`. Commit `.showcase/config.json` and `.showcase/demos/*/{demo,plan,timeline}.json` to keep demos reproducible. Recordings and exports are git-ignored.

## Known limitations (V1)

- Video resolution equals the browser viewport, because Chromium's screencast is CSS-pixel sized. For a sharper video, record at a larger viewport, for example `"viewport": { "width": 1600, "height": 900 }`.
- Only the main page is rendered. Popups and extra tabs are recorded but not composited.
- Recording runs in Chromium. Browser-only: no desktop or system-level capture yet.
- The desktop editor (Tauri) isn't built. Editing happens in `timeline.json`.

---
name: showcase
description: Record a polished demo video (MP4 with smart zoom, cursor and captions) of a web app feature using the `showcase` CLI. Use when the user asks to "make a demo", "record a walkthrough", "create a demo video", or to turn a Playwright test into a video.
---

# Showcase: demo videos from code

`showcase` runs a browser flow with Playwright, records it, and exports
`.showcase/demos/<id>/exports/<id>.mp4` plus `.srt`/`.vtt` captions. It works in any web project.

## Setup

1. Run `showcase doctor`. If `showcase` isn't found, tell the user to run `npm link` in the Showcase repo.
2. If the project has no `.showcase/config.json`, run `showcase init`. Check the reported App URL. If it's wrong, re-run `showcase init --base-url <url>` (and `--start "<cmd>"` when Playwright has no `webServer`).

Recording commands take 30–120 s. Give them a long timeout. They run non-interactively, so always pass `--yes`.

## Pick a route

**A. An existing Playwright test covers the flow** (preferred: most reliable):
```bash
showcase analyze                       # lists tests as "title  file:line"
showcase create --test "tests/tickets.spec.ts:4" --yes
```
The test file is never modified.

**B. You already understand the feature: write the plan yourself.**
Run `showcase plan-schema` for the exact format, write the plan to `/tmp/<name>.plan.json`, then:
```bash
showcase create --plan /tmp/<name>.plan.json --yes
```
Plan rules:
- Every step has all fields. Use `null` for unused ones.
- `navigate.url` is a path relative to the base URL.
- Prefer `target.role` + `target.name`, then `label`, `placeholder`, `text`, `testId`. Copy strings exactly from the source.
- `select.value` is the visible option label. End with an `expectVisible`, `expectText` or `expectUrl` step that proves the outcome.
- `caption` explains the purpose in under 9 words ("Set the ticket priority to High").
- `importance: "high"` on the key action and the visible result; those get zoomed.
- Credentials go in as `{{env.NAME}}` placeholders, never literal secrets. Mark irreversible steps `destructive: true`.

**C. Let Showcase plan it** (it calls Claude itself, through ANTHROPIC_API_KEY or Bedrock):
```bash
showcase create "Demonstrate how to <feature>" --yes
```

## When a run fails

No video is exported. Read `.showcase/demos/<id>/runs/<latest>/diagnostics.md`: it has the failing step, the error, and an accessibility snapshot of the page. Fix `.showcase/demos/<id>/plan.json` using the exact roles and names from the snapshot, then run `showcase run <id> --yes`. Stop after about 3 attempts and report what's blocking.

Don't edit the app's source code or its tests to make a demo pass, unless the user asks you to.

## Polish

`.showcase/demos/<id>/timeline.json` holds `captions` (`start`/`end` in seconds, `text`), `zooms` (`start`, `end`, `scale`, `center` in CSS px) and `intro`. The `events` array shows when each interaction happened. Edit it, then run `showcase export <id>` (add `--no-captions` for a clean cut). Re-rendering takes a few seconds and doesn't re-record.

## Safety

- Never pass `--allow-destructive` unless the user explicitly approved running those steps against this environment.
- Plans can only navigate to the app's base URL (plus `allowedHosts` in the config).

## Report back

Give the MP4 path, its duration, and the list of captions, so the user can review them without opening the file.

# Contributing to herdr-gauges

`CLAUDE.md` and `AGENTS.md` are symlinks to this file. Edit only this file.

## Overview

- Status bar for [Herdr](https://herdr.dev) tab bar: CPU, RAM, drives, GPU, Claude and Codex plan usage.
- User documentation and configuration keys: [README.md](README.md).
- License: [MIT](LICENSE).

## Project structure

| File | Role |
|---|---|
| [status.mjs](status.mjs) | Builds one tab bar entry per run; exports the parsers and formatters |
| [install.mjs](install.mjs) | Writes the entries and the refresh key into Herdr's `config.toml` |
| [config.json](config.json) | User settings, read at every run; defaults are `DEFAULTS` in `status.mjs` |
| [test.mjs](test.mjs) | Tests |

Data flow:

- Herdr runs `node status.mjs [hw | claude <profile> | codex | refresh]`; each call prints one entry (`refresh` prints nothing).
- No argument: CPU and RAM, plus repo, branch and changes in full mode.
- Claude usage: `claude -p /usage --safe-mode --no-session-persistence`, one profile per `~/.claude` or `~/.claude-<name>` folder that has `projects/`.
- Codex usage: session logs in `CODEX_HOME` or `~/.codex`, under `sessions/`.
- Caches: `herdr-gauges-*.json` in the OS temp directory.
- Drives (letters C to Z) and GPU (`typeperf`) work on Windows only.

## Tech stack

- Node.js, ES modules (`.mjs`), built-in modules only.
- No `package.json`, no dependencies, no build step.
- Node.js 18.17 or later (`readdirSync` with `recursive`, `statfsSync`).

## Setup

Requirements: see [README.md](README.md#requirements).

```
node install.mjs --dry-run
node install.mjs
```

Run `node install.mjs` again after adding a Claude profile or changing `timeoutSeconds`.

## Commands

All tests:

```
node --test test.mjs
```

One test, by name:

```
node --test --test-name-pattern="parseStatus" test.mjs
```

Print the CPU/RAM entry:

```
node status.mjs
```

Preview the unreleased changelog (needs [git-cliff](https://git-cliff.org)):

```
git cliff --unreleased
```

## Conventions

- Match the existing style: 2 spaces, double quotes, semicolons, `node:` import prefix.
- Comments, identifiers and documentation in English.
- Comments explain why, not what.
- Main branch: `main`.
- Commits: [Conventional Commits](https://www.conventionalcommits.org), grouped by type in the changelog ([cliff.toml](cliff.toml)).
- Release tags: `vX.Y.Z`.

## Testing

- `node:test` with `node:assert/strict`, all in [test.mjs](test.mjs).
- Test the exported pure functions (`parse*`, `limitsText`, `metric`, `merge`); pass `now` and config as arguments.

## Agent rules

- Do not add dependencies: Node built-ins only.
- Do not read credentials, and do not touch Claude Code's settings or status line.
- Git calls keep `core.fsmonitor=false` and `--no-optional-locks`: a repo's `fsmonitor` is a command git would run.
- WSL UNC working directories go through the distro's git (`wsl.exe`).
- Herdr cuts each entry at 80 characters: keep one entry per part.
- Herdr strips colors: emoji marks carry the level.
- Herdr runs commands with `cmd.exe /d /c` on Windows: quote only a path that needs it.
- `merge` in `install.mjs` must stay idempotent, keep the rest of `config.toml`, and refuse a `tab_bar_right` with other entries.
- `install.mjs` without `--dry-run` rewrites the real Herdr config (backup `config.toml.bak-gauges`) and reloads Herdr.

## Contribution workflow

1. Make the change, with a test in `test.mjs` for new logic.
2. Run `node --test test.mjs`.
3. After changes to `install.mjs`, check `node install.mjs --dry-run`.
4. Update [README.md](README.md) when behavior or configuration changes.

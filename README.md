# herdr-gauges

A small status bar for [Herdr](https://herdr.dev), in the tab bar, visible from every tab and space.

Compact (default): CPU, RAM, the plan limits and whatever else needs attention:

```
🟢CPU 12% · 🟡RAM 80% · 🔴C: 14GB | pers 12/42% · work 45/🟡59% (1d) · cdx 7/3%
```

Full (`"compact": false`):

```
my-repo main *3 ↑1 | 🟢CPU 12% · 🟡RAM 80% · 🔴C: 14GB · 🟢GPU 7% | Claude [personal] 🟢s 12% (2.2 h) 🟢w 42% (2 d) · ...
```

- CPU, RAM, drives and GPU usage (as Task Manager counts it, Windows `typeperf`); compact shows
  CPU and RAM always (see `always`), the others only from the warning threshold up; drives are shown
  as free space;
- per Claude profile (`~/.claude`, `~/.claude-<name>`): percent used of the current session (5-hour
  window) and of the week; the time to the reset (`h` hours, `d` days) is shown only on a warning in
  compact mode; `-` if not known;
- Codex: the same two values, read from its latest session logs (`~/.codex/sessions`, or
  `CODEX_HOME`), so they are as fresh as the last Codex session on this machine;
- a `*` after plan values marks old ones: read more than `staleMinutes` ago, or the last reading of
  `/usage` failed;
- `prefix+u` refreshes: it asks every profile now, then reloads Herdr's config, which runs every entry
  again (a notification says when it starts and ends); the bar ends with a `⟳ ^B u` reminder, since Herdr
  entries cannot be clicked.

Marks: 🔴 red, 🟡 yellow, 🟢 green (full mode, and `always` resources), ⚪ unknown (full mode only).

Node.js built-ins only. Plan usage comes from `claude -p /usage --safe-mode` (no model call), asked
every 5 minutes per profile; Claude Code's own settings and status line are not touched.

## Configuration

`config.json`, next to the script, read at every run (no reload needed, except `timeoutSeconds`):

| Key | Meaning |
|---|---|
| `compact` | `true` compact, `false` full |
| `always` | resources compact shows even below their threshold: any of `cpu`, `ram`, `disk`, `gpu`; `[]` none |
| `staleMinutes` | age after which plan values get a `*` |
| `timeoutSeconds` | how long Herdr waits for the CPU/RAM and Codex entries; run `node install.mjs` after changing it |
| `thresholds.cpu`, `ram`, `disk`, `gpu`, `week` | `[yellow from, red from]`, percent used |
| `thresholds.session` | `[yellow over, red over]`, percent expected at the reset at the current pace |

A file that is missing or not valid JSON means the defaults.

## Requirements

- [Herdr](https://herdr.dev).
- Node.js 18.17 or later, no packages to install.
- Claude plan usage: the `claude` CLI, logged in. On Windows it must be a `claude.exe` (native
  install): the `.cmd` shim of an npm install is not found.
- Codex plan usage (optional): session logs of a local Codex CLI.
- Drives and GPU are shown on Windows only; the rest does not depend on the platform.

## Install

```
node install.mjs --dry-run
node install.mjs
```

Writes the tab bar entries and the refresh key into Herdr's `config.toml` (the file named by
`HERDR_CONFIG_PATH`, else `%APPDATA%\herdr\config.toml` or `~/.config/herdr/config.toml`), with this
folder's path and the Claude profiles found, keeps a backup (`config.toml.bak-gauges`), checks the
result and reloads Herdr. Run it again after adding a profile. It refuses to touch a `tab_bar_right`
that holds other entries: then add the lines of `--dry-run` by hand. To uninstall, delete the blocks
between the `herdr-gauges` markers.

Herdr cuts each tab bar entry at 80 characters, hence one entry per part, and hides the whole status
area when the window is too narrow for it next to the tabs.

## License

[MIT](LICENSE)

## Test

```
node --test test.mjs
node status.mjs
```

// Writes the status bar entries and the refresh key into Herdr's config.toml, with this folder's path
// and the profiles found on this machine. Safe to run again (e.g. after adding a profile).
// `node install.mjs --dry-run` prints the result instead.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS, loadConfig, profiles } from "./status.mjs";

const BEGIN = "# >>> herdr-gauges (written by install.mjs)";
const END = "# <<< herdr-gauges";
const KEY = "prefix+u";

// `hint` names the refresh key at the end of the bar ("" for none): Herdr entries cannot be clicked.
function blocks(script, names, codex, hint, quick) {
  // Herdr runs commands with `cmd.exe /d /c` on Windows: quote only a path that needs it.
  const command = (args) => `'node ${/\s/.test(script) ? `"${script}"` : script}${args && ` ${args}`}'`;
  const item = (args, every, timeout) => `  { type = "command", command = ${command(args)}, interval_seconds = ${every}, timeout_seconds = ${timeout} },`;
  const text = (t) => `  { type = "text", text = "${t}" },`;
  const plans = [...names.map((n) => item(`claude ${n}`, 30, 60)), ...(codex ? [item("codex", 30, quick)] : [])];
  return {
    ui: [
      BEGIN,
      "tab_bar_right = [",
      item("", 10, quick),
      text(" "), // the next entry brings its own dot
      item("hw", 30, 60),
      ...plans.flatMap((plan, i) => [text(i ? " · " : " | "), plan]),
      ...(hint ? [text(` | ⟳ ${hint}`)] : []),
      "]",
      'tab_bar_right_separator = ""',
      END,
    ].join("\n"),
    key: [BEGIN, "[[keys.command]]", `key = "${KEY}"`, 'type = "shell"', `command = ${command("refresh")}`, END].join("\n"),
  };
}

// Returns the new config text. Throws rather than touch a `tab_bar_right` holding someone else's entries.
export function merge(config, script, names, codex, quick = DEFAULTS.timeoutSeconds) {
  let text = config.replace(/\r\n/g, "\n").replace(new RegExp(`\\n?${BEGIN.replace(/[()]/g, "\\$&")}[\\s\\S]*?${END}\\n?`, "g"), "\n");
  const array = /^[ \t]*tab_bar_right[ \t]*=[ \t]*\[(?:[ \t]*\][^\n]*|[\s\S]*?\n[ \t]*\])[^\n]*\n?/m.exec(text);
  if (array) {
    const foreign = array[0]
      .split("\n")
      .slice(1)
      .some((line) => line.trim().startsWith("{") && !line.includes('type = "text"') && !line.includes("status.mjs"));
    if (foreign) throw new Error("config.toml already has its own tab_bar_right entries: add ours by hand (see --dry-run)");
    text = text.replace(array[0], "");
  }
  text = text.replace(/^(?:# empty: the separators[^\n]*\n)?[ \t]*tab_bar_right_separator[ \t]*=[^\n]*\n?/m, "");
  const bound = new RegExp(`=[ \\t]*"${KEY.replace("+", "\\+")}"`).test(text);
  if (bound) console.warn(`${KEY} is already bound: refresh key not added`);
  const prefix = /^[ \t]*prefix[ \t]*=[ \t]*"([^"]+)"/m.exec(text)?.[1] ?? "ctrl+b";
  const hint = bound ? "" : `${prefix.replace(/^ctrl\+(.)$/, (_, c) => `^${c.toUpperCase()}`)} ${KEY.slice("prefix+".length)}`;
  const { ui, key } = blocks(script, names, codex, hint, quick);
  text = /^\[ui\][ \t]*$/m.test(text) ? text.replace(/^\[ui\][ \t]*$/m, () => `[ui]\n${ui}`) : `${text.trimEnd()}\n\n[ui]\n${ui}\n`;
  if (!bound) text = `${text.trimEnd()}\n\n${key}\n`;
  return text.replace(/\n{3,}/g, "\n\n");
}

function install(dryRun) {
  const file =
    process.env.HERDR_CONFIG_PATH ||
    (process.platform === "win32" ? join(process.env.APPDATA, "herdr", "config.toml") : join(homedir(), ".config", "herdr", "config.toml"));
  const script = fileURLToPath(new URL("status.mjs", import.meta.url)).replace(/\\/g, "/");
  const names = profiles().map((p) => p.name).sort();
  const codex = existsSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"));
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const after = merge(before, script, names, codex, loadConfig().timeoutSeconds);
  if (dryRun) return console.log(after);
  const backup = `${file}.bak-gauges`;
  if (before) copyFileSync(file, backup);
  writeFileSync(file, before.includes("\r\n") ? after.replace(/\n/g, "\r\n") : after);
  const herdr = (...args) => execFileSync(process.env.HERDR_BIN_PATH || "herdr", args, { encoding: "utf8", windowsHide: true });
  try {
    herdr("config", "check");
  } catch (error) {
    if (before) copyFileSync(backup, file);
    throw new Error(`herdr rejected the new config, restored the old one: ${error.stdout || error.message}`);
  }
  try {
    herdr("server", "reload-config");
  } catch {
    console.warn("Herdr is not running: the bar appears at its next start");
  }
  console.log(`${file}: profiles ${names.join(", ") || "none"}${codex ? ", Codex" : ""}; refresh with ${KEY}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) install(process.argv.includes("--dry-run"));

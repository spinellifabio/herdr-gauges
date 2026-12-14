// Status entries for Herdr `ui.tab_bar_right`: machine resources and AI plan usage. Herdr strips
// colors from command output, so an emoji in front of a value carries them. `config.json` chooses
// compact or full, and the thresholds.
// Claude usage comes from `claude -p /usage` (a built-in command: no model call), Codex usage from
// its local session logs; no credentials are read here.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { cpus, freemem, homedir, tmpdir, totalmem } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const CPU_CACHE = join(tmpdir(), "herdr-gauges-cpu.json");
const USAGE_MS = 5 * 60_000; // how often each profile is asked
const SESSION_MS = 5 * 3_600_000;
const SHORT_NAMES = { personal: "pers" };
// One per level.
const MARKS = ["🟢", "🟡", "🔴"];

// [warning, critical]; `session` is the usage expected at the reset, the others the current value.
export const DEFAULTS = {
  compact: true,
  always: ["cpu", "ram"], // resources compact shows even below their threshold
  staleMinutes: 60, // plan limits read longer ago than this get a "*"
  timeoutSeconds: 30, // Herdr's limit for the quick entries; applied by install.mjs
  thresholds: { cpu: [75, 90], ram: [80, 90], disk: [80, 90], gpu: [75, 90], week: [50, 90], session: [80, 100] },
};

const run = (cmd, args, options) =>
  new Promise((done) => {
    const child = execFile(cmd, args, { windowsHide: true, ...options }, (error, stdout) => done(error ? null : stdout));
    child.stdin?.end();
  });

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

const writeJson = (path, value) => {
  try {
    writeFileSync(path, JSON.stringify(value));
  } catch {
    // no cache: next run computes again
  }
};

// Read at every run, so edits apply without reloading Herdr. A missing or broken file means defaults.
export function loadConfig() {
  const own = readJson(fileURLToPath(new URL("config.json", import.meta.url)));
  return {
    compact: own?.compact ?? DEFAULTS.compact,
    always: own?.always ?? DEFAULTS.always,
    staleMinutes: own?.staleMinutes ?? DEFAULTS.staleMinutes,
    timeoutSeconds: own?.timeoutSeconds ?? DEFAULTS.timeoutSeconds,
    thresholds: { ...DEFAULTS.thresholds, ...own?.thresholds },
  };
}

// Levels: 0 fine, 1 warning, 2 critical.
const level = (value, [warn, critical]) => (value >= critical ? 2 : value >= warn ? 1 : 0);

// Compact shows a resource only when it needs attention (or is listed in `always`), full always.
export function metric(config, key, value, label, text) {
  const lv = level(value, config.thresholds[key]);
  return config.compact && !lv && !config.always.includes(key) ? null : `${MARKS[lv]}${label}${text}`;
}

// Parses `git status --porcelain=v2 --branch`.
export function parseStatus(out) {
  const s = { branch: "?", ahead: 0, behind: 0, changed: 0 };
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) s.branch = line.slice(14).trim();
    else if (line.startsWith("# branch.ab ")) [s.ahead, s.behind] = line.slice(12).split(" ").map((n) => Math.abs(Number(n)));
    else if (line && !line.startsWith("#")) s.changed++;
  }
  return s;
}

function git(cwd, args) {
  // Windows git rejects repos inside WSL (dubious ownership): use the distro's git there.
  const wsl = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i.exec(cwd);
  // A repo's own `core.fsmonitor` is a command git would run, unasked, every few seconds.
  const safe = ["-c", "core.fsmonitor=false", "--no-optional-locks"];
  const [cmd, argv] = wsl
    ? ["wsl.exe", ["-d", wsl[1], "-e", "git", ...safe, "-C", wsl[2].replace(/\\/g, "/") || "/", ...args]]
    : ["git", [...safe, "-C", cwd, ...args]];
  return run(cmd, argv, { timeout: 5000 });
}

const gitStatus = async (cwd) => {
  const out = await git(cwd, ["status", "--porcelain=v2", "--branch"]);
  return out && parseStatus(out);
};

// Full mode only: repo, branch and changes of the focused pane.
async function repoPart(cwd) {
  const [top, s] = await Promise.all([git(cwd, ["rev-parse", "--show-toplevel"]), gitStatus(cwd)]);
  if (!top || !s) return null;
  return [basename(top.trim()), s.branch, s.changed && `*${s.changed}`, s.ahead && `↑${s.ahead}`, s.behind && `↓${s.behind}`]
    .filter(Boolean)
    .join(" ");
}

const cpuTimes = () =>
  cpus().reduce((a, { times: t }) => ({ idle: a.idle + t.idle, total: a.total + t.user + t.nice + t.sys + t.idle + t.irq }), { idle: 0, total: 0 });

// CPU is the average since the previous run: nothing to wait for. Missing on the first run.
function systemPart(config) {
  const before = readJson(CPU_CACHE);
  const now = cpuTimes();
  writeJson(CPU_CACHE, now);
  const cpu = before && now.total > before.total && Math.round(100 * (1 - (now.idle - before.idle) / (now.total - before.total)));
  const ram = Math.round(100 * (1 - freemem() / totalmem()));
  return [typeof cpu === "number" && metric(config, "cpu", cpu, "CPU ", `${cpu}%`), metric(config, "ram", ram, "RAM ", `${ram}%`)]
    .filter(Boolean)
    .join(" · ");
}

// Every drive letter that answers, as free space: short, so many drives still leave room for the GPU.
function diskParts(config) {
  return [..."CDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => {
    try {
      const { blocks, bavail, bsize } = statfsSync(`${letter}:/`);
      if (!blocks) return null; // empty card reader or optical drive
      const used = Math.round(100 * (1 - bavail / blocks));
      const free = Math.round((bavail * bsize) / 1024 ** 3);
      return metric(config, "disk", used, `${letter}: `, `${free}GB`);
    } catch {
      return null; // no such drive
    }
  });
}

// GPU usage as Task Manager counts it: the busiest engine type, each summed over all processes.
// Takes the CSV of `typeperf` (a header row of counter names, a row of values).
export function parseGpu(csv) {
  const [names, values] = csv
    .split(/\r?\n/)
    .filter((line) => line.startsWith('"'))
    .map((line) => line.slice(1, -1).split('","'));
  if (!values) return null;
  const engines = new Map();
  names.forEach((name, i) => {
    const engine = /(phys_\d+)_.*engtype_([^)]*)\)/.exec(name);
    if (engine) engines.set(`${engine[1]} ${engine[2]}`, (engines.get(`${engine[1]} ${engine[2]}`) ?? 0) + (Number(values[i].replace(",", ".")) || 0));
  });
  return engines.size ? Math.min(100, Math.round(Math.max(...engines.values()))) : null;
}

async function hardwarePart(config) {
  const out = await run("typeperf", ["\\GPU Engine(*)\\Utilization Percentage", "-sc", "1"], { timeout: 45_000, maxBuffer: 16 * 1024 * 1024 });
  const gpu = out ? parseGpu(out) : null;
  const unknown = config.compact ? null : "⚪GPU -";
  const parts = [...diskParts(config), gpu === null ? unknown : metric(config, "gpu", gpu, "GPU ", `${gpu}%`)].filter(Boolean).join(" · ");
  // Herdr trims entries, so the dot joining this one to CPU/RAM leads it; skipped when those can be absent.
  const follows = !config.compact || config.always.includes("cpu") || config.always.includes("ram");
  return parts && follows ? `· ${parts}` : parts;
}

// Reads the two limits out of the text of `/usage`, e.g.
// "Current session: 8% used · 2h 17m of 5h · resets Dec 14, 1:40pm (Europe/Rome)" (local time).
export function parseUsage(text, now) {
  const limits = {};
  for (const [key, title] of [["five_hour", "session"], ["seven_day", "week \\(all models\\)"]]) {
    const line = new RegExp(`^Current ${title}: (\\d+)% used(.*)$`, "m").exec(text);
    if (!line) continue;
    limits[key] = { used_percentage: Number(line[1]) };
    const at = /resets (?:([A-Z][a-z]{2}) (\d+),? (?:at )?)?(\d+)(?::(\d+))?(am|pm)/.exec(line[2]);
    if (!at) continue;
    const [, month, day, hour, minute = 0, half] = at;
    const reset = new Date(now);
    if (month) reset.setMonth("JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(month) / 3, Number(day));
    reset.setHours((Number(hour) % 12) + (half === "pm" ? 12 : 0), Number(minute), 0, 0);
    // a reset is never far in the past: it is next year's (or tomorrow's, without a date)
    if (reset.getTime() < now - 86_400_000 && month) reset.setFullYear(reset.getFullYear() + 1);
    else if (reset.getTime() < now && !month) reset.setDate(reset.getDate() + 1);
    limits[key].resets_at = reset.getTime() / 1000;
  }
  return limits;
}

// The last limits recorded in a Codex session log, in the same shape as `parseUsage`.
export function parseCodexLimits(log) {
  for (const line of log.split("\n").reverse()) {
    if (!line.includes('"rate_limits":{')) continue;
    let found, at;
    try {
      const record = JSON.parse(line);
      found = record.payload?.rate_limits;
      at = Date.parse(record.timestamp) || undefined;
    } catch {
      continue; // a line still being written
    }
    const windows = [found?.primary, found?.secondary].filter(Boolean);
    if (!windows.length) continue;
    const limits = Object.fromEntries(
      windows.map((w) => [w.window_minutes <= 300 ? "five_hour" : "seven_day", { used_percentage: Math.round(w.used_percent), resets_at: w.resets_at }]),
    );
    return at ? { ...limits, at } : limits;
  }
  return null;
}

// Codex has no usage command: read what its latest sessions recorded (as fresh as the last one).
function codexLimits() {
  const dir = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
  try {
    const latest = readdirSync(dir, { recursive: true })
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ path: join(dir, f), at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
      .slice(0, 5); // a session just opened has no limits yet
    for (const { path } of latest) {
      const limits = parseCodexLimits(readFileSync(path, "utf8"));
      if (limits) return limits;
    }
  } catch {
    // no Codex here
  }
  return null;
}

// Time left to the reset: days from one day up, hours below.
export function timeLeft(ms) {
  const hours = ms / 3_600_000;
  return hours >= 24 ? `${Math.round(hours / 24)} d` : `${hours.toFixed(1)} h`;
}

// The session is judged on its pace: the usage expected at the reset if it goes on at the average
// rate so far. By default red if it would run out before (over 100%), yellow over 80%.
function sessionLevel(used, msLeft, [warn, critical]) {
  if (used >= 100) return 2;
  const elapsed = Math.max(0.1, 1 - msLeft / SESSION_MS); // floor: the first minutes say little
  const expected = used / elapsed;
  return expected > critical ? 2 : expected > warn ? 1 : 0;
}

// Percent used of the current session (5-hour window) and of the week.
// Full: "🟢s 23% (3.5 h) 🟡w 55% (2 d)". Compact: "23/🟡55% (2d)", mark and reset time only on a
// warning. A window that is unknown, or has reset since it was read, is "-". A trailing "*" marks old
// values: read more than `staleMinutes` ago (`limits.at`), or the last reading failed.
export function limitsText(limits, now, config = DEFAULTS) {
  const windows = [["five_hour", "s "], ["seven_day", "w "]].map(([key, label]) => {
    const w = limits?.[key];
    if (w?.used_percentage == null || w.resets_at * 1000 <= now) return { label };
    const msLeft = w.resets_at && w.resets_at * 1000 - now;
    const lv = key === "five_hour" && msLeft ? sessionLevel(w.used_percentage, msLeft, config.thresholds.session) : level(w.used_percentage, config.thresholds.week);
    return { label, lv, used: w.used_percentage, left: msLeft ? timeLeft(msLeft) : null };
  });
  const old = limits?.failed || now - limits?.at > config.staleMinutes * 60_000;
  const mark = old && windows.some((w) => w.lv !== undefined) ? "*" : "";
  if (!config.compact) {
    return windows.map((w) => (w.lv === undefined ? `⚪${w.label}-` : `${MARKS[w.lv]}${w.label}${w.used}%${w.left ? ` (${w.left})` : ""}`)).join(" ") + mark;
  }
  const [session, week] = windows.map((w) => (w.lv === undefined ? "-" : `${w.lv ? MARKS[w.lv] : ""}${w.used}`));
  const values = week !== "-" ? `${session}/${week}%` : session !== "-" ? `${session}%/-` : "-";
  const times = windows.filter((w) => w.lv && w.left).map((w) => w.left.replace(" ", ""));
  return (times.length ? `${values} (${times.join(", ")})` : values) + mark;
}

// `~/.claude` is "personal", `~/.claude-<name>` is <name>; only folders that hold sessions count.
export function profiles() {
  return readdirSync(homedir())
    .filter((n) => /^\.claude(-[\w-]+)?$/.test(n) && existsSync(join(homedir(), n, "projects")))
    .map((n) => ({ name: n.slice(8) || "personal", dir: n === ".claude" ? null : join(homedir(), n) }));
}

async function askUsage({ dir }) {
  const env = { ...process.env };
  if (dir) env.CLAUDE_CONFIG_DIR = dir;
  else delete env.CLAUDE_CONFIG_DIR; // Herdr may have been started from another profile
  // --safe-mode: no hooks, plugins or MCP servers, so it starts several times faster and runs nothing of ours.
  const out = await run("claude", ["-p", "/usage", "--safe-mode", "--no-session-persistence"], { env, cwd: tmpdir(), timeout: 45_000 });
  return out && parseUsage(out, Date.now());
}

// One cache file per profile: the bar entries run independently of each other. A failed reading keeps
// the last values, with the time they were read.
async function usage(name, force = false) {
  const profile = profiles().find((p) => p.name === name);
  if (!profile) return null;
  const file = join(tmpdir(), `herdr-gauges-usage-${name}.json`);
  const cache = readJson(file);
  if (!force && cache && Date.now() - cache.at < USAGE_MS) return cache.limits;
  const read = await askUsage(profile);
  const limits = read && Object.keys(read).length ? { ...read, at: Date.now() } : cache?.limits && { ...cache.limits, failed: true };
  writeJson(file, { at: Date.now(), limits });
  return limits;
}

// Bound to a key: asks every profile now, then reloads Herdr, which runs every entry again.
async function refresh() {
  const herdr = process.env.HERDR_BIN_PATH || "herdr";
  const notify = (text) => run(herdr, ["notification", "show", "Herdr Gauges", "--body", text], { timeout: 5000 });
  await notify("Refreshing...");
  await Promise.all(profiles().map(({ name }) => usage(name, true)));
  await run(herdr, ["server", "reload-config"], { timeout: 30_000 });
  await notify("Refreshed");
}

// Herdr cuts every tab bar entry at 80 characters, so each part is an entry of its own:
// no argument = CPU/RAM, `hw` = disks and GPU, `claude <profile>`, `codex`; `refresh` prints nothing.
// An empty entry is hidden by Herdr.
async function entry(what, name) {
  const config = loadConfig();
  if (what === "refresh") return refresh().then(() => "");
  if (what === "hw") return hardwarePart(config);
  if (what === "claude") {
    const label = config.compact ? (SHORT_NAMES[name] ?? name) : `Claude [${name}]`;
    return `${label} ${limitsText(await usage(name), Date.now(), config)}`;
  }
  if (what === "codex") return `${config.compact ? "cdx" : "Codex"} ${limitsText(codexLimits(), Date.now(), config)}`;
  const system = systemPart(config); // before git, not to measure it
  const repo = config.compact ? null : await repoPart(process.env.HERDR_ACTIVE_PANE_CWD || process.cwd());
  // a long branch name must not push CPU/RAM past the cut
  return [repo && (repo.length > 50 ? `${repo.slice(0, 49)}…` : repo), system].filter(Boolean).join(" | ");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await entry(...process.argv.slice(2)));

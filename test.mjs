import assert from "node:assert/strict";
import { test } from "node:test";
import { merge } from "./install.mjs";
import { DEFAULTS, limitsText, metric, parseCodexLimits, parseGpu, parseStatus, parseUsage } from "./status.mjs";

const full = { ...DEFAULTS, compact: false };

test("compact shows a resource only past its threshold, with custom thresholds", () => {
  assert.equal(metric(DEFAULTS, "gpu", 10, "GPU ", "10%"), null);
  assert.equal(metric(DEFAULTS, "ram", 79, "RAM ", "79%"), "🟢RAM 79%"); // in `always`
  assert.equal(metric({ ...DEFAULTS, always: [] }, "ram", 79, "RAM ", "79%"), null);
  assert.equal(metric(DEFAULTS, "ram", 80, "RAM ", "80%"), "🟡RAM 80%");
  assert.equal(metric(full, "ram", 79, "RAM ", "79%"), "🟢RAM 79%");
  assert.equal(metric({ ...DEFAULTS, thresholds: { ram: [50, 60] } }, "ram", 79, "RAM ", "79%"), "🔴RAM 79%");
});

test("compact limits: dot and reset time only on a warning", () => {
  const window = (used, hours) => ({ used_percentage: used, resets_at: hours * 3600 });
  assert.equal(limitsText({ five_hour: window(12, 2.2), seven_day: window(42, 48) }, 0), "12/42%");
  assert.equal(limitsText({ five_hour: window(45, 2.5), seven_day: window(59, 24) }, 0), "🟡45/🟡59% (2.5h, 1d)");
  assert.equal(limitsText({ seven_day: window(3, 48) }, 0), "-/3%");
  assert.equal(limitsText({ five_hour: window(12, 2) }, 0), "12%/-");
  assert.equal(limitsText(undefined, 0), "-");
});

test("parseGpu takes the busiest engine type, summed over processes", () => {
  const counter = (pid, type) => `\\\\PC\\GPU Engine(pid_${pid}_luid_0x0_0x1_phys_0_eng_0_engtype_${type})\\Utilization Percentage`;
  const row = (cells) => cells.map((c) => `"${c}"`).join(",");
  const csv = ["", row(["(PDH-CSV 4.0)", counter(1, "3D"), counter(2, "3D"), counter(1, "Copy")]), row(["12/14/2026 11:00:00", "10.5", "20,2", "4"]), "Exiting."].join("\r\n");
  assert.equal(parseGpu(csv), 31);
  assert.equal(parseGpu("Error: no valid counters."), null);
});

test("parseCodexLimits takes the last record and maps windows by length", () => {
  const record = (used) =>
    JSON.stringify({ payload: { rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: 1 }, secondary: { used_percent: 3, window_minutes: 10080, resets_at: 2 } } } });
  assert.deepEqual(parseCodexLimits([record(5), record(7), '{"rate_limits":{'].join("\n")), {
    five_hour: { used_percentage: 7, resets_at: 1 },
    seven_day: { used_percentage: 3, resets_at: 2 },
  });
  assert.equal(parseCodexLimits('{"payload":{}}'), null);
});

test("old or failed readings get a *", () => {
  const limits = { five_hour: { used_percentage: 12 }, seven_day: { used_percentage: 42 } };
  const hour = 3_600_000;
  assert.equal(limitsText({ ...limits, at: 0 }, hour), "12/42%");
  assert.equal(limitsText({ ...limits, at: 0 }, hour + 1), "12/42%*");
  assert.equal(limitsText({ ...limits, failed: true }, 0), "12/42%*");
  assert.equal(limitsText({ failed: true }, 0), "-");
  const record = JSON.stringify({ timestamp: "2026-12-14T10:00:00.000Z", payload: { rate_limits: { primary: { used_percent: 1, window_minutes: 300 } } } });
  assert.equal(parseCodexLimits(record).at, Date.UTC(2026, 11, 14, 10));
});

test("parseStatus", () => {
  const out = "# branch.head main\n# branch.ab +2 -1\n1 .M N... a\n? b\n";
  assert.deepEqual(parseStatus(out), { branch: "main", ahead: 2, behind: 1, changed: 2 });
});

test("parseUsage reads percent and reset of both windows", () => {
  const now = new Date(2026, 11, 14, 10, 58).getTime();
  const out = [
    "Current session: 8% used · 2h 17m of 5h · resets Dec 14, 1:40pm (Europe/Rome)",
    "Current week (all models): 42% used · day 6 of 7 · resets Dec 16, 1am (Europe/Rome)",
  ].join("\r\n");
  assert.deepEqual(parseUsage(out, now), {
    five_hour: { used_percentage: 8, resets_at: new Date(2026, 11, 14, 13, 40).getTime() / 1000 },
    seven_day: { used_percentage: 42, resets_at: new Date(2026, 11, 16, 1, 0).getTime() / 1000 },
  });
  assert.equal(parseUsage("Current week (all models): 1% used · resets Jan 2, 12am", now).seven_day.resets_at, new Date(2027, 0, 2).getTime() / 1000);
  assert.deepEqual(parseUsage("Current session: 0% used", now), { five_hour: { used_percentage: 0 } });
  assert.deepEqual(parseUsage("Please log in", now), {});
});

const h = 3600; // seconds
const sessionColor = (used, hoursLeft) => limitsText({ five_hour: { used_percentage: used, resets_at: hoursLeft * h } }, 0, full).split("s ")[0];

test("limitsText: percent used, time to reset, - when missing or already reset", () => {
  const limits = { five_hour: { used_percentage: 23, resets_at: 3.5 * h }, seven_day: { used_percentage: 50, resets_at: 48 * h } };
  assert.equal(limitsText(limits, 0, full), "🟢s 23% (3.5 h) 🟡w 50% (2 d)");
  assert.equal(limitsText(limits, 4 * h * 1000, full), "⚪s - 🟡w 50% (2 d)");
  assert.equal(limitsText(undefined, 0, full), "⚪s - ⚪w -");
});

test("session color follows the pace to the reset", () => {
  assert.equal(sessionColor(60, 4), "🔴"); // 60% in the first hour
  assert.equal(sessionColor(60, 0.5), "🟢"); // 60% with half an hour left
  assert.equal(sessionColor(45, 2.5), "🟡"); // 90% expected at the reset
  assert.equal(sessionColor(100, 0.1), "🔴");
});

test("install merge: replaces only its own entries, idempotent, keeps the rest", () => {
  const old = '[ui]\npane_borders = "auto"\ntab_bar_right = [\n  { type = "command", command = "node C:/x/status.mjs" },\n  { type = "text", text = " | " },\n]\ntab_bar_right_separator = ""\n\n[theme]\nname = "gruvbox"\n';
  const once = merge(old, "C:/x/status.mjs", ["personal", "work"], true);
  assert.equal(merge(once, "C:/x/status.mjs", ["personal", "work"], true), once);
  assert.equal(once.match(/tab_bar_right =/g).length, 1);
  assert.match(once, /claude work/);
  assert.match(once, /status\.mjs codex', interval_seconds = 30, timeout_seconds = 30/);
  assert.match(merge("", "C:/x/status.mjs", [], false, 45), /timeout_seconds = 45/);
  assert.match(once, /key = "prefix\+u"/);
  assert.match(once, /pane_borders = "auto"/);
  assert.match(once, /⟳ \^B u/);
  assert.match(once, /\[theme\]\nname = "gruvbox"/);
  assert.throws(() => merge('[ui]\ntab_bar_right = [\n  { type = "datetime" },\n]\n', "C:/x/status.mjs", [], false), /own tab_bar_right/);
  assert.match(merge("", "C:/a b/status.mjs", [], false), /'node "C:\/a b\/status\.mjs"'/);
});

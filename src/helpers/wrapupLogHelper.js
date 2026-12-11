import moment from "moment";
import isElectron from "is-electron";
import platformHelper from "./platformHelper";

// Persistence and formatting of the Friday wrap-up log.
//
// The log lives in localStorage under WRAPUP_KEY as one object keyed by ISO
// week ("2026-W46"). Each value is:
//   { win, drag, next, savedAt, stats?, shipped? }
// where stats = { shipped, carriedOver, overdueNow, deadlinesNext } and
// shipped = [{ name, count }] are a snapshot of the week taken when it was
// saved (older entries only have win/drag/next/savedAt).
//
// Because localStorage is wiped by an import and is not restored by
// storageRepository.load_json, exportTool merges the log of the backup with
// the local one through merge() below, so a wrap-up is never lost on import.
export const WRAPUP_KEY = "fridayRitualLog";

export function weekKey(m) {
  let mm = m || moment();
  return mm.isoWeekYear() + "-W" + String(mm.isoWeek()).padStart(2, "0");
}

// Accepts the raw localStorage string or an already parsed object.
export function parseLog(raw) {
  if (!raw) return {};
  try {
    let value = typeof raw === "string" ? JSON.parse(raw) : raw;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    return {};
  }
}

export function loadLog() {
  try {
    return parseLog(localStorage.getItem(WRAPUP_KEY));
  } catch (e) {
    return {};
  }
}

export function saveLog(log) {
  try {
    localStorage.setItem(WRAPUP_KEY, JSON.stringify(log));
    return true;
  } catch (e) {
    return false;
  }
}

// Union of two logs. When both have the same week, the entry saved last wins.
export function mergeLogs(a, b) {
  let out = { ...(a || {}) };
  Object.keys(b || {}).forEach((key) => {
    let incoming = b[key];
    if (!incoming || typeof incoming !== "object") return;
    let current = out[key];
    if (!current || String(incoming.savedAt || "") > String(current.savedAt || "")) {
      out[key] = incoming;
    }
  });
  return out;
}

export function weekBounds(key) {
  let start = moment(key, "GGGG-[W]WW");
  if (!start.isValid()) return null;
  return { start: start.clone().startOf("isoWeek"), end: start.clone().endOf("isoWeek") };
}

export function weekLabel(key, language) {
  let b = weekBounds(key);
  if (!b) return key;
  let s = b.start.clone().locale(language || "en");
  let e = b.end.clone().locale(language || "en");
  return `${s.format("D MMM")} → ${e.format("D MMM YYYY")}`;
}

// Newest week first. Keys that are not ISO weeks are ignored.
export function listWeeks(log) {
  return Object.keys(log || {})
    .filter((k) => /^\d{4}-W\d{2}$/.test(k) && log[k] && typeof log[k] === "object")
    .sort()
    .reverse()
    .map((k) => ({ key: k, entry: log[k] }));
}

export function entryToMarkdown(key, entry, language) {
  let e = entry || {};
  let lines = [];
  lines.push(`# Weekly review: ${weekLabel(key, language)} (${key})`);
  lines.push("");
  if (e.stats) {
    lines.push(
      `**Shipped:** ${e.stats.shipped} · **Carried over:** ${e.stats.carriedOver} · **Overdue:** ${e.stats.overdueNow} · **Deadlines next 7d:** ${e.stats.deadlinesNext}`
    );
    lines.push("");
  }
  if (e.shipped && e.shipped.length) {
    lines.push("## Shipped this week");
    e.shipped.forEach((g) => lines.push(`- ${g.name}: ${g.count}`));
    lines.push("");
  }
  lines.push("## The big thing you shipped");
  lines.push(e.win || "_(empty)_");
  lines.push("");
  lines.push("## The topic you are dragging");
  lines.push(e.drag || "_(empty)_");
  lines.push("");
  lines.push("## First thing Monday");
  lines.push(e.next || "_(empty)_");
  lines.push("");
  return lines.join("\n");
}

export function allToMarkdown(log, language) {
  let parts = listWeeks(log).map((w) => entryToMarkdown(w.key, w.entry, language));
  return parts.join("\n---\n\n");
}

export function downloadText(filename, text) {
  let blob = new Blob([text], { type: "text/markdown" });
  let url = URL.createObjectURL(blob);
  let a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Plain-text safety copy: writes WrapUps/weekly-review-<week>.md inside the
// configured backup folder (the OneDrive one), so a wrap-up also survives a
// lost app data folder. Electron only and best-effort; resolves to
// { ok, file?, error? } and never throws.
export function writeToBackupFolder(config, key, entry, language) {
  try {
    if (!isElectron()) return { ok: false, error: "not-electron" };
    let folder = config && config.backupEnabled ? config.backupFolderPath : "";
    if (!folder) return { ok: false, error: "no-backup-folder" };
    if (platformHelper.isForeignPath(folder)) return { ok: false, error: "foreign-path" };
    const os = require("os");
    const fs = require("fs");
    const path = require("path");
    let resolved = folder;
    if (resolved.startsWith("~")) resolved = path.join(os.homedir(), resolved.slice(1));
    else if (resolved.startsWith("$HOME")) resolved = path.join(os.homedir(), resolved.slice(5));
    let dir = path.join(resolved, "WrapUps");
    fs.mkdirSync(dir, { recursive: true });
    let file = path.join(dir, `weekly-review-${key}.md`);
    fs.writeFileSync(file, entryToMarkdown(key, entry, language), "utf-8");
    return { ok: true, file: file };
  } catch (e) {
    console.log("[wrapups] " + (e && e.message));
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

export default {
  KEY: WRAPUP_KEY,
  weekKey,
  parseLog,
  loadLog,
  saveLog,
  mergeLogs,
  weekBounds,
  weekLabel,
  listWeeks,
  entryToMarkdown,
  allToMarkdown,
  downloadText,
  writeToBackupFolder,
};

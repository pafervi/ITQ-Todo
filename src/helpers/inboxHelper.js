import moment from "moment";
import imageHelper from "./imageHelper";
import phasedProjectHelper from "./phasedProjectHelper";

// Inbox for log entries written by Claude (or any other tool).
//
// A shared folder acts as a mailbox:
//   <inbox>/_index.json     written by the app: valid projects and phases
//   <inbox>/_README.md      written by the app: the format, for whoever writes
//   <inbox>/inbox/*.json    dropped by Claude: one entry or an array of entries
//   <inbox>/processed/      files that were added to the feed
//   <inbox>/rejected/       files that could not be added, plus a .reason.txt
//
// This module holds only the pure logic (no fs, no store, no DOM) so it can be
// unit-tested. inboxWatcher.js does the file system and store work.
//
// Entry file format (all keys optional except text and a project):
//   { "project": "<projectId or exact project name>",
//     "kind": "note" | "milestone" | "decision" | "block",   (default "note")
//     "text": "what happened",
//     "date": "YYYY-MM-DD",                                  (default today)
//     "phase": "<phaseId or exact phase name>",
//     "blockEndDate": "YYYY-MM-DD",                          (kind "block" only)
//     "images": ["data:image/png;base64,..."],
//     "id": "any-unique-string" }                            (dedupe on re-drop)

export const KINDS = ["note", "milestone", "decision", "block"];
export const MAX_TEXT = 5000;
export const MAX_ITEMS_PER_FILE = 50;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const SOURCE = "claude";

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validDate(value) {
  let m = moment(value, "YYYY-MM-DD", true);
  return m.isValid() ? m.format("YYYY-MM-DD") : null;
}

// Only phased projects that are not archived can receive entries.
export function eligibleProjects(cTodoListIds, phasesByProject) {
  return (cTodoListIds || [])
    .filter((l) => l && phasedProjectHelper.isPhased(l) && !l.archived)
    .map((l) => ({
      projectId: String(l.listId),
      name: l.listName || "",
      phases: ((phasesByProject && phasesByProject[l.listId]) || [])
        .slice()
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((p) => ({ id: p.id, name: p.name || "", status: p.status || "pending" })),
    }));
}

// The file the app writes so the writer knows the valid destinations.
export function buildIndex(projects, appVersion) {
  return {
    app: "LatticeTodo",
    appVersion: appVersion || "",
    note: "Drop JSON files into the inbox/ folder. See _README.md for the format.",
    kinds: KINDS,
    maxTextLength: MAX_TEXT,
    projects: projects,
  };
}

export function readmeText() {
  return [
    "# LatticeTodo inbox",
    "",
    "Drop `.json` files into the `inbox/` folder and the app adds them to the",
    "log feed of a phased project. Valid projects and phases are in `_index.json`.",
    "",
    "One file holds one entry or an array of up to " + MAX_ITEMS_PER_FILE + " entries:",
    "",
    "```json",
    "{",
    '  "project": "<projectId or exact project name from _index.json>",',
    '  "kind": "note | milestone | decision | block",',
    '  "text": "What happened (max ' + MAX_TEXT + ' characters)",',
    '  "date": "YYYY-MM-DD",',
    '  "phase": "<phaseId or exact phase name, optional>",',
    '  "blockEndDate": "YYYY-MM-DD, only for kind block, optional",',
    '  "images": ["data:image/png;base64,..."],',
    '  "id": "optional unique string, the same id is never added twice"',
    "}",
    "```",
    "",
    "Write the file as `name.json.tmp` and rename it to `name.json` when it is",
    "complete, so the app never reads half a file.",
    "",
    "Processed files move to `processed/`. Files that cannot be added move to",
    "`rejected/` with a `.reason.txt` next to them.",
    "",
  ].join("\n");
}

// Parses the content of one inbox file into a list of raw items.
// Returns { ok: true, items } or { ok: false, error }.
export function parsePayload(text) {
  let data;
  try {
    data = JSON.parse(String(text || "").replace(/^\uFEFF/, ""));
  } catch (e) {
    return { ok: false, error: "invalid JSON: " + (e && e.message) };
  }
  let items = Array.isArray(data) ? data : [data];
  if (!items.length) return { ok: false, error: "empty array" };
  if (items.length > MAX_ITEMS_PER_FILE) return { ok: false, error: "more than " + MAX_ITEMS_PER_FILE + " entries in one file" };
  return { ok: true, items: items };
}

function findProject(projects, ref) {
  let key = str(ref);
  if (!key) return { error: "missing project" };
  let byId = projects.find((p) => p.projectId === key);
  if (byId) return { project: byId };
  let lower = key.toLowerCase();
  let byName = projects.filter((p) => p.name.trim().toLowerCase() === lower);
  if (byName.length === 1) return { project: byName[0] };
  if (byName.length > 1) return { error: 'project name "' + key + '" is ambiguous, use the projectId' };
  return { error: 'unknown project "' + key + '"' };
}

function findPhase(project, ref) {
  let key = str(ref);
  if (!key) return { phaseId: null };
  let byId = project.phases.find((p) => p.id === key);
  if (byId) return { phaseId: byId.id };
  let lower = key.toLowerCase();
  let byName = project.phases.filter((p) => p.name.trim().toLowerCase() === lower);
  if (byName.length === 1) return { phaseId: byName[0].id };
  return { error: byName.length > 1 ? 'phase name "' + key + '" is ambiguous, use the phase id' : 'unknown phase "' + key + '"' };
}

// Validates one raw item and turns it into a LogEntry.
// ctx: { projects, existingInboxIds: { [projectId]: Set }, now }.
// Returns { ok: true, entry } or { ok: false, error }.
export function validateItem(raw, ctx) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "entry is not an object" };

  let found = findProject(ctx.projects || [], raw.project !== undefined ? raw.project : raw.projectId);
  if (found.error) return { ok: false, error: found.error };
  let project = found.project;

  let text = str(raw.text);
  if (!text) return { ok: false, error: "text is empty" };
  if (text.length > MAX_TEXT) return { ok: false, error: "text is longer than " + MAX_TEXT + " characters" };

  let kind = raw.kind === undefined || raw.kind === null || raw.kind === "" ? "note" : String(raw.kind).toLowerCase();
  if (KINDS.indexOf(kind) < 0) return { ok: false, error: 'unknown kind "' + raw.kind + '"' };

  let date;
  if (raw.date === undefined || raw.date === null || raw.date === "") {
    date = moment(ctx.now || undefined).format("YYYY-MM-DD");
  } else {
    date = validDate(raw.date);
    if (!date) return { ok: false, error: 'date "' + raw.date + '" is not YYYY-MM-DD' };
  }

  let blockEndDate = null;
  if (kind === "block" && raw.blockEndDate) {
    blockEndDate = validDate(raw.blockEndDate);
    if (!blockEndDate) return { ok: false, error: 'blockEndDate "' + raw.blockEndDate + '" is not YYYY-MM-DD' };
    if (blockEndDate < date) return { ok: false, error: "blockEndDate is before date" };
  }

  let phase = findPhase(project, raw.phase !== undefined ? raw.phase : raw.phaseId);
  if (phase.error) return { ok: false, error: phase.error };

  let inboxId = str(raw.id !== undefined ? String(raw.id) : "").slice(0, 120);
  if (inboxId) {
    let seen = ctx.existingInboxIds && ctx.existingInboxIds[project.projectId];
    if (seen && seen.has(inboxId)) return { ok: false, error: "duplicate", duplicate: true };
  }

  let entry = {
    id: phasedProjectHelper.newId("le"),
    projectId: project.projectId,
    phaseId: phase.phaseId,
    date: date,
    kind: kind,
    text: text,
    blockEndDate: blockEndDate,
    images: imageHelper.sanitizeImages(raw.images),
    source: SOURCE,
  };
  if (inboxId) entry.inboxId = inboxId;
  return { ok: true, entry: entry };
}

// Processes the content of one file. Entries that carry an id seen earlier in
// the same file count as duplicates too.
// Returns { accepted: [entry], errors: [{ index, error }], duplicates: n, fileError? }.
export function processPayload(text, ctx) {
  let parsed = parsePayload(text);
  if (!parsed.ok) return { accepted: [], errors: [], duplicates: 0, fileError: parsed.error };
  let seen = {};
  Object.keys(ctx.existingInboxIds || {}).forEach((k) => (seen[k] = new Set(ctx.existingInboxIds[k])));
  let local = { ...ctx, existingInboxIds: seen };
  let accepted = [];
  let errors = [];
  let duplicates = 0;
  parsed.items.forEach((item, index) => {
    let res = validateItem(item, local);
    if (res.ok) {
      accepted.push(res.entry);
      if (res.entry.inboxId) {
        if (!seen[res.entry.projectId]) seen[res.entry.projectId] = new Set();
        seen[res.entry.projectId].add(res.entry.inboxId);
      }
    } else if (res.duplicate) {
      duplicates++;
    } else {
      errors.push({ index: index, error: res.error });
    }
  });
  return { accepted: accepted, errors: errors, duplicates: duplicates };
}

// Text for the .reason.txt written next to a rejected file.
export function reasonText(result) {
  if (result.fileError) return "File rejected: " + result.fileError + "\n";
  let lines = result.errors.map((e) => "Entry " + (e.index + 1) + ": " + e.error);
  return (lines.length ? lines.join("\n") : "Nothing to add") + "\n";
}

// Files the watcher should read: .json, not hidden, not an index/readme.
export function isInboxFileName(name) {
  return typeof name === "string" && /\.json$/i.test(name) && !name.startsWith(".") && !name.startsWith("_");
}

// "~/x" or "$HOME/x" to an absolute path, given the home directory.
export function expandHome(folder, home) {
  let f = String(folder || "").trim();
  if (!f) return "";
  if (f === "~" || f.startsWith("~/") || f.startsWith("~\\")) return home + f.slice(1);
  if (f.startsWith("$HOME")) return home + f.slice(5);
  return f;
}

// Name for a file moved to processed/ or rejected/: timestamp prefix keeps
// repeated drops of the same name apart and sorted.
export function archivedName(name, now) {
  let safe = String(name || "entry.json").replace(/[^A-Za-z0-9._-]+/g, "_");
  return moment(now || undefined).format("YYYYMMDD-HHmmss") + "-" + safe;
}

export default {
  KINDS,
  MAX_TEXT,
  MAX_ITEMS_PER_FILE,
  MAX_FILE_BYTES,
  SOURCE,
  eligibleProjects,
  buildIndex,
  readmeText,
  parsePayload,
  validateItem,
  processPayload,
  reasonText,
  isInboxFileName,
  expandHome,
  archivedName,
};

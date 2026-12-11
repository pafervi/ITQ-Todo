import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createInboxWatcher } from "../inboxWatcher";
import inboxHelper from "../inboxHelper";

// The Electron renderer plugin rewrites imports of fs, os, path and module to
// a shim that needs a global require, so the real Node modules are taken from
// process.getBuiltinModule (Node 22.3 and later).
const fs = process.getBuiltinModule("fs");
const os = process.getBuiltinModule("os");
const path = process.getBuiltinModule("path");

const lists = [{ listId: "p1", type: "phased", listName: "Al-pair stability in MFI" }];
const phases = { p1: [{ id: "ph-a", name: "Benchmark DFT", status: "done", order: 0 }] };

let root;
let added;
let saveOk;
let existing;

function makeWatcher(overrides) {
  return createInboxWatcher({
    fs: fs,
    path: path,
    appVersion: "3.1.0",
    settleMs: 0,
    loadContext: async () => ({ projects: inboxHelper.eligibleProjects(lists, phases), existingInboxIds: existing }),
    addEntries: async (entries) => {
      if (!saveOk) return false;
      added.push(...entries);
      entries.forEach((e) => {
        if (e.inboxId) (existing[e.projectId] = existing[e.projectId] || new Set()).add(e.inboxId);
      });
      return true;
    },
    ...overrides,
  });
}

function drop(name, content) {
  fs.writeFileSync(path.join(root, "inbox", name), typeof content === "string" ? content : JSON.stringify(content));
}
const ls = (dir) => fs.readdirSync(path.join(root, dir)).sort();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-inbox-"));
  added = [];
  saveOk = true;
  existing = {};
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("folders and index", () => {
  it("creates the layout and a README", () => {
    makeWatcher().ensureFolders(root);
    expect(ls("")).toEqual(["_README.md", "inbox", "processed", "rejected"]);
    expect(fs.readFileSync(path.join(root, "_README.md"), "utf-8")).toBe(inboxHelper.readmeText());
  });

  it("writes _index.json once and only rewrites it when the content changes", () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    let projects = inboxHelper.eligibleProjects(lists, phases);
    expect(w.writeIndex(root, projects)).toBe(true);
    expect(w.writeIndex(root, projects)).toBe(false);
    let idx = JSON.parse(fs.readFileSync(path.join(root, "_index.json"), "utf-8"));
    expect(idx.projects[0]).toMatchObject({ projectId: "p1", name: "Al-pair stability in MFI" });
    expect(idx.projects[0].phases[0]).toMatchObject({ id: "ph-a", name: "Benchmark DFT" });
    expect(w.writeIndex(root, [])).toBe(true);
    expect(ls("")).not.toContain("_index.json.tmp");
  });
});

describe("scan", () => {
  it("adds a valid entry and moves the file to processed/", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("a.json", { project: "p1", text: "Ran the benchmark", phase: "Benchmark DFT" });
    let res = await w.scan(root);
    expect(res).toMatchObject({ added: 1, processed: 1, rejected: 0 });
    expect(added[0]).toMatchObject({ projectId: "p1", phaseId: "ph-a", source: "claude", text: "Ran the benchmark" });
    expect(ls("inbox")).toEqual([]);
    expect(ls("processed")).toHaveLength(1);
    expect(ls("processed")[0]).toMatch(/^\d{8}-\d{6}-a\.json$/);
  });

  it("rejects a file with no valid entry and writes the reason", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("bad.json", { project: "nope", text: "x" });
    drop("broken.json", "{oops");
    let res = await w.scan(root);
    expect(res).toMatchObject({ added: 0, rejected: 2 });
    expect(added).toEqual([]);
    let rejected = ls("rejected");
    expect(rejected).toHaveLength(4);
    let reason = rejected.find((n) => /bad\.json\.reason\.txt$/.test(n));
    expect(fs.readFileSync(path.join(root, "rejected", reason), "utf-8")).toContain('unknown project "nope"');
    let broken = rejected.find((n) => /broken\.json\.reason\.txt$/.test(n));
    expect(fs.readFileSync(path.join(root, "rejected", broken), "utf-8")).toContain("invalid JSON");
  });

  it("adds the valid part of a mixed file and keeps a reason for the rest", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("mix.json", [{ project: "p1", text: "good" }, { project: "p1", text: "" }]);
    let res = await w.scan(root);
    expect(res).toMatchObject({ added: 1, processed: 1, rejected: 0 });
    let processed = ls("processed");
    expect(processed).toHaveLength(2);
    expect(processed.some((n) => n.endsWith(".reason.txt"))).toBe(true);
  });

  it("treats an id that was already added as processed, without adding it twice", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("one.json", { project: "p1", text: "x", id: "same" });
    await w.scan(root);
    drop("two.json", { project: "p1", text: "x", id: "same" });
    let res = await w.scan(root);
    expect(added).toHaveLength(1);
    expect(res).toMatchObject({ added: 0, processed: 1, rejected: 0 });
  });

  it("sees entries added by an earlier file when deduplicating the next one", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("a.json", { project: "p1", text: "x", id: "k" });
    drop("b.json", { project: "p1", text: "x", id: "k" });
    await w.scan(root);
    expect(added).toHaveLength(1);
  });

  it("leaves the file in place when the entries could not be saved", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    saveOk = false;
    drop("a.json", { project: "p1", text: "x" });
    let res = await w.scan(root);
    expect(res.added).toBe(0);
    expect(ls("inbox")).toEqual(["a.json"]);
    saveOk = true;
    await w.scan(root);
    expect(added).toHaveLength(1);
    expect(ls("inbox")).toEqual([]);
  });

  it("ignores temp files, other extensions and the index", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("half.json.tmp", { project: "p1", text: "x" });
    drop("note.txt", "hello");
    drop("_index.json", {});
    let res = await w.scan(root);
    expect(res).toMatchObject({ added: 0, processed: 0, rejected: 0 });
    expect(ls("inbox")).toEqual(["_index.json", "half.json.tmp", "note.txt"]);
  });

  it("waits for files that were touched a moment ago", async () => {
    vi.useFakeTimers();
    try {
      let w = makeWatcher({ settleMs: 60 * 1000 });
      w.ensureFolders(root);
      drop("fresh.json", { project: "p1", text: "x" });
      let res = await w.scan(root);
      expect(res).toMatchObject({ added: 0, pending: 1 });
      expect(ls("inbox")).toEqual(["fresh.json"]);
      w.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects files above the size limit", async () => {
    let w = makeWatcher();
    w.ensureFolders(root);
    drop("huge.json", "x".repeat(inboxHelper.MAX_FILE_BYTES + 1));
    let res = await w.scan(root);
    expect(res.rejected).toBe(1);
    expect(ls("rejected").some((n) => n.endsWith(".reason.txt"))).toBe(true);
  });

  it("scans again when a file arrives while a scan is running", async () => {
    let first = true;
    let w = makeWatcher({
      loadContext: async () => {
        if (first) {
          first = false;
          // A second file lands while the first one is being processed.
          drop("late.json", { project: "p1", text: "late" });
          await w.scan(root); // would be dropped without the rescan request
        }
        return { projects: inboxHelper.eligibleProjects(lists, phases), existingInboxIds: existing };
      },
    });
    w.ensureFolders(root);
    drop("early.json", { project: "p1", text: "early" });
    await w.scan(root);
    await new Promise((r) => setTimeout(r, 300));
    expect(added.map((e) => e.text).sort()).toEqual(["early", "late"]);
    expect(ls("inbox")).toEqual([]);
    w.stop();
  });

  it("does nothing without a folder", async () => {
    let res = await makeWatcher().scan("");
    expect(res).toEqual({ added: 0, processed: 0, rejected: 0, pending: 0 });
  });
});

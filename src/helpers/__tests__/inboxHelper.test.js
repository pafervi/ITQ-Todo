import { describe, it, expect } from "vitest";
import inboxHelper from "../inboxHelper";

const NOW = "2026-12-11";
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const lists = [
  { listId: "p1", type: "phased", listName: "Al-pair stability in MFI" },
  { listId: "p2", type: "phased", listName: "Old project", archived: true },
  { listId: "p3", type: "checklist", listName: "Groceries" },
  { listId: "p4", type: "phased", listName: "Dup" },
  { listId: "p5", type: "phased", listName: "dup" },
];
const phases = {
  p1: [
    { id: "ph-b", name: "MACE training", status: "active", order: 1 },
    { id: "ph-a", name: "Benchmark DFT", status: "done", order: 0 },
  ],
};
const projects = inboxHelper.eligibleProjects(lists, phases);
const ctx = { projects: projects, existingInboxIds: {}, now: NOW };

describe("eligibleProjects / buildIndex", () => {
  it("keeps only phased, non archived projects and orders phases", () => {
    expect(projects.map((p) => p.projectId)).toEqual(["p1", "p4", "p5"]);
    expect(projects[0].phases.map((p) => p.id)).toEqual(["ph-a", "ph-b"]);
    expect(projects[1].phases).toEqual([]);
  });

  it("builds an index with the kinds and the projects", () => {
    let idx = inboxHelper.buildIndex(projects, "3.1.0");
    expect(idx.app).toBe("LatticeTodo");
    expect(idx.appVersion).toBe("3.1.0");
    expect(idx.kinds).toEqual(["note", "milestone", "decision", "block"]);
    expect(idx.projects).toBe(projects);
  });

  it("documents the format in the README", () => {
    let txt = inboxHelper.readmeText();
    expect(txt).toContain("_index.json");
    expect(txt).toContain("name.json.tmp");
  });
});

describe("parsePayload", () => {
  it("accepts one object or an array", () => {
    expect(inboxHelper.parsePayload('{"a":1}').items).toHaveLength(1);
    expect(inboxHelper.parsePayload('[{"a":1},{"a":2}]').items).toHaveLength(2);
  });

  it("strips a BOM and rejects invalid, empty and oversized payloads", () => {
    expect(inboxHelper.parsePayload("﻿{}").ok).toBe(true);
    expect(inboxHelper.parsePayload("{oops").ok).toBe(false);
    expect(inboxHelper.parsePayload("[]").ok).toBe(false);
    let many = JSON.stringify(new Array(inboxHelper.MAX_ITEMS_PER_FILE + 1).fill({}));
    expect(inboxHelper.parsePayload(many).ok).toBe(false);
  });
});

describe("validateItem", () => {
  it("builds a LogEntry with source claude and defaults", () => {
    let res = inboxHelper.validateItem({ project: "p1", text: "  Ran the NEB  " }, ctx);
    expect(res.ok).toBe(true);
    expect(res.entry).toMatchObject({
      projectId: "p1",
      phaseId: null,
      date: NOW,
      kind: "note",
      text: "Ran the NEB",
      blockEndDate: null,
      images: [],
      source: "claude",
    });
    expect(res.entry.id).toMatch(/^le-/);
    expect(res.entry.inboxId).toBeUndefined();
  });

  it("resolves project and phase by name, case-insensitively", () => {
    let res = inboxHelper.validateItem({ project: "al-pair STABILITY in mfi", phase: "mace training", text: "x", kind: "Decision" }, ctx);
    expect(res.ok).toBe(true);
    expect(res.entry.projectId).toBe("p1");
    expect(res.entry.phaseId).toBe("ph-b");
    expect(res.entry.kind).toBe("decision");
  });

  it("accepts projectId and phaseId as alternative keys", () => {
    let res = inboxHelper.validateItem({ projectId: "p1", phaseId: "ph-a", text: "x" }, ctx);
    expect(res.ok).toBe(true);
    expect(res.entry.phaseId).toBe("ph-a");
  });

  it("rejects unknown, archived, checklist and ambiguous projects", () => {
    expect(inboxHelper.validateItem({ project: "nope", text: "x" }, ctx).error).toContain("unknown project");
    expect(inboxHelper.validateItem({ project: "p2", text: "x" }, ctx).error).toContain("unknown project");
    expect(inboxHelper.validateItem({ project: "p3", text: "x" }, ctx).error).toContain("unknown project");
    expect(inboxHelper.validateItem({ project: "Dup", text: "x" }, ctx).error).toContain("ambiguous");
    expect(inboxHelper.validateItem({ text: "x" }, ctx).error).toBe("missing project");
  });

  it("rejects an unknown phase, a bad kind, bad dates and empty or huge text", () => {
    expect(inboxHelper.validateItem({ project: "p1", phase: "zzz", text: "x" }, ctx).error).toContain("unknown phase");
    expect(inboxHelper.validateItem({ project: "p1", kind: "idea", text: "x" }, ctx).error).toContain("unknown kind");
    expect(inboxHelper.validateItem({ project: "p1", date: "11/12/2026", text: "x" }, ctx).error).toContain("YYYY-MM-DD");
    expect(inboxHelper.validateItem({ project: "p1", text: "   " }, ctx).error).toBe("text is empty");
    expect(inboxHelper.validateItem({ project: "p1", text: "a".repeat(inboxHelper.MAX_TEXT + 1) }, ctx).ok).toBe(false);
    expect(inboxHelper.validateItem("string", ctx).ok).toBe(false);
    expect(inboxHelper.validateItem(null, ctx).ok).toBe(false);
  });

  it("keeps blockEndDate only for blocks and checks its order", () => {
    let ok = inboxHelper.validateItem({ project: "p1", kind: "block", date: "2026-12-01", blockEndDate: "2026-12-05", text: "Queue" }, ctx);
    expect(ok.entry.blockEndDate).toBe("2026-12-05");
    let note = inboxHelper.validateItem({ project: "p1", kind: "note", blockEndDate: "2026-12-05", text: "x" }, ctx);
    expect(note.entry.blockEndDate).toBeNull();
    let bad = inboxHelper.validateItem({ project: "p1", kind: "block", date: "2026-12-05", blockEndDate: "2026-12-01", text: "x" }, ctx);
    expect(bad.ok).toBe(false);
  });

  it("filters images: only valid image data URLs survive", () => {
    let res = inboxHelper.validateItem({ project: "p1", text: "x", images: [PNG, "https://evil/x.png", "data:text/html;base64,AAAA"] }, ctx);
    expect(res.entry.images).toEqual([PNG]);
  });

  it("flags an id that was already added to that project as a duplicate", () => {
    let seen = { ...ctx, existingInboxIds: { p1: new Set(["abc"]) } };
    let res = inboxHelper.validateItem({ project: "p1", text: "x", id: "abc" }, seen);
    expect(res.ok).toBe(false);
    expect(res.duplicate).toBe(true);
    expect(inboxHelper.validateItem({ project: "p4", text: "x", id: "abc" }, seen).ok).toBe(true);
  });
});

describe("processPayload", () => {
  it("adds valid entries and reports the invalid ones by position", () => {
    let text = JSON.stringify([{ project: "p1", text: "one" }, { project: "zzz", text: "two" }, { project: "p1", text: "three", kind: "milestone" }]);
    let res = inboxHelper.processPayload(text, ctx);
    expect(res.accepted.map((e) => e.text)).toEqual(["one", "three"]);
    expect(res.errors).toEqual([{ index: 1, error: 'unknown project "zzz"' }]);
  });

  it("drops a repeated id inside the same file and across calls", () => {
    let text = JSON.stringify([{ project: "p1", text: "a", id: "x" }, { project: "p1", text: "b", id: "x" }]);
    let first = inboxHelper.processPayload(text, ctx);
    expect(first.accepted).toHaveLength(1);
    expect(first.duplicates).toBe(1);
    let again = inboxHelper.processPayload(text, { ...ctx, existingInboxIds: { p1: new Set(["x"]) } });
    expect(again.accepted).toHaveLength(0);
    expect(again.duplicates).toBe(2);
  });

  it("reports a file level error for broken JSON", () => {
    let res = inboxHelper.processPayload("{oops", ctx);
    expect(res.fileError).toContain("invalid JSON");
    expect(inboxHelper.reasonText(res)).toContain("File rejected");
  });

  it("writes a readable reason for entry errors", () => {
    let res = inboxHelper.processPayload(JSON.stringify([{ project: "p1", text: "" }]), ctx);
    expect(inboxHelper.reasonText(res)).toBe("Entry 1: text is empty\n");
  });

  it("does not mutate the ids passed in the context", () => {
    let existing = { p1: new Set(["x"]) };
    inboxHelper.processPayload(JSON.stringify([{ project: "p1", text: "a", id: "y" }]), { ...ctx, existingInboxIds: existing });
    expect(existing.p1.has("y")).toBe(false);
  });
});

describe("file helpers", () => {
  it("picks only visible .json files that are not the index", () => {
    expect(inboxHelper.isInboxFileName("a.json")).toBe(true);
    expect(inboxHelper.isInboxFileName("A.JSON")).toBe(true);
    expect(inboxHelper.isInboxFileName("a.json.tmp")).toBe(false);
    expect(inboxHelper.isInboxFileName("_index.json")).toBe(false);
    expect(inboxHelper.isInboxFileName(".hidden.json")).toBe(false);
    expect(inboxHelper.isInboxFileName("note.txt")).toBe(false);
  });

  it("expands ~ and $HOME", () => {
    expect(inboxHelper.expandHome("~/OneDrive/Inbox", "/home/pau")).toBe("/home/pau/OneDrive/Inbox");
    expect(inboxHelper.expandHome("$HOME/x", "/home/pau")).toBe("/home/pau/x");
    expect(inboxHelper.expandHome("/abs/path", "/home/pau")).toBe("/abs/path");
    expect(inboxHelper.expandHome("  ", "/home/pau")).toBe("");
  });

  it("makes safe archive names with a timestamp prefix", () => {
    expect(inboxHelper.archivedName("my entry (1).json", "2026-12-11T19:30:05")).toBe("20261211-193005-my_entry_1_.json");
  });
});

import { describe, it, expect, beforeEach, vi } from "vitest";
import moment from "moment";
import wrapupLogHelper from "../wrapupLogHelper";

function stubLocalStorage() {
  let data = {};
  vi.stubGlobal("localStorage", {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
  });
  return data;
}

describe("wrapupLogHelper", () => {
  beforeEach(() => {
    stubLocalStorage();
  });

  describe("parseLog", () => {
    it("returns an empty object for missing or broken input", () => {
      expect(wrapupLogHelper.parseLog(null)).toEqual({});
      expect(wrapupLogHelper.parseLog("")).toEqual({});
      expect(wrapupLogHelper.parseLog("{oops")).toEqual({});
      expect(wrapupLogHelper.parseLog("[1,2]")).toEqual({});
      expect(wrapupLogHelper.parseLog("42")).toEqual({});
    });

    it("accepts a JSON string or an already parsed object", () => {
      let log = { "2026-W50": { win: "a" } };
      expect(wrapupLogHelper.parseLog(JSON.stringify(log))).toEqual(log);
      expect(wrapupLogHelper.parseLog(log)).toEqual(log);
    });
  });

  describe("loadLog / saveLog", () => {
    it("round-trips through localStorage", () => {
      let log = { "2026-W50": { win: "a", savedAt: "2026-12-11T10:00:00Z" } };
      expect(wrapupLogHelper.saveLog(log)).toBe(true);
      expect(wrapupLogHelper.loadLog()).toEqual(log);
    });

    it("never throws when storage is unavailable", () => {
      vi.stubGlobal("localStorage", {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("full");
        },
      });
      expect(wrapupLogHelper.loadLog()).toEqual({});
      expect(wrapupLogHelper.saveLog({ a: 1 })).toBe(false);
    });
  });

  describe("mergeLogs", () => {
    it("keeps the union of both logs", () => {
      let a = { "2026-W48": { win: "a", savedAt: "2026-11-27T10:00:00Z" } };
      let b = { "2026-W50": { win: "b", savedAt: "2026-12-11T10:00:00Z" } };
      expect(Object.keys(wrapupLogHelper.mergeLogs(a, b)).sort()).toEqual(["2026-W48", "2026-W50"]);
    });

    it("keeps the entry saved last when both have the same week, in either order", () => {
      let older = { "2026-W49": { win: "older", savedAt: "2026-12-04T10:00:00Z" } };
      let newer = { "2026-W49": { win: "newer", savedAt: "2026-12-05T10:00:00Z" } };
      expect(wrapupLogHelper.mergeLogs(older, newer)["2026-W49"].win).toBe("newer");
      expect(wrapupLogHelper.mergeLogs(newer, older)["2026-W49"].win).toBe("newer");
    });

    it("ignores junk values and tolerates null logs", () => {
      let merged = wrapupLogHelper.mergeLogs(null, { "2026-W50": null, "2026-W49": 3, "2026-W48": { win: "ok" } });
      expect(Object.keys(merged)).toEqual(["2026-W48"]);
      expect(wrapupLogHelper.mergeLogs(undefined, undefined)).toEqual({});
    });

    it("does not mutate its inputs", () => {
      let a = { "2026-W49": { win: "a", savedAt: "1" } };
      let b = { "2026-W49": { win: "b", savedAt: "2" } };
      wrapupLogHelper.mergeLogs(a, b);
      expect(a["2026-W49"].win).toBe("a");
    });
  });

  describe("listWeeks", () => {
    it("sorts newest first and drops keys that are not ISO weeks", () => {
      let log = { "2026-W40": {}, "2026-W50": {}, "2025-W52": {}, junk: {}, "2026-W9": {}, "2026-W41": null };
      expect(wrapupLogHelper.listWeeks(log).map((w) => w.key)).toEqual(["2026-W50", "2026-W40", "2025-W52"]);
    });
  });

  describe("weekKey / weekLabel", () => {
    it("uses the ISO week year, not the calendar year", () => {
      expect(wrapupLogHelper.weekKey(moment("2026-12-11"))).toBe("2026-W50");
      expect(wrapupLogHelper.weekKey(moment("2026-12-31"))).toBe("2026-W53");
      expect(wrapupLogHelper.weekKey(moment("2027-01-01"))).toBe("2026-W53");
      expect(wrapupLogHelper.weekKey(moment("2024-12-30"))).toBe("2025-W01");
    });

    it("labels a week from Monday to Sunday", () => {
      expect(wrapupLogHelper.weekLabel("2026-W50", "en")).toBe("7 Dec → 13 Dec 2026");
    });

    it("falls back to the key when it is not a week", () => {
      expect(wrapupLogHelper.weekLabel("nonsense", "en")).toBe("nonsense");
    });
  });

  describe("markdown", () => {
    let entry = {
      win: "Closed the loop",
      drag: "",
      next: "Relaunch NEB",
      stats: { shipped: 3, carriedOver: 2, overdueNow: 1, deadlinesNext: 4 },
      shipped: [{ name: "ITQ-MFI", count: 3 }],
    };

    it("writes stats, shipped per project and the three prompts", () => {
      let md = wrapupLogHelper.entryToMarkdown("2026-W50", entry, "en");
      expect(md).toContain("# Weekly review: 7 Dec → 13 Dec 2026 (2026-W50)");
      expect(md).toContain("**Shipped:** 3 · **Carried over:** 2 · **Overdue:** 1 · **Deadlines next 7d:** 4");
      expect(md).toContain("- ITQ-MFI: 3");
      expect(md).toContain("Closed the loop");
      expect(md).toContain("Relaunch NEB");
    });

    it("marks empty prompts and copes with old entries that have no snapshot", () => {
      let md = wrapupLogHelper.entryToMarkdown("2026-W40", { win: "x", drag: "", next: "" }, "en");
      expect(md).not.toContain("**Shipped:**");
      expect(md).not.toContain("## Shipped this week");
      expect(md.match(/_\(empty\)_/g)).toHaveLength(2);
    });

    it("joins every week newest first, separated by a rule", () => {
      let log = { "2026-W49": { win: "a" }, "2026-W50": { win: "b" } };
      let md = wrapupLogHelper.allToMarkdown(log, "en");
      expect(md.indexOf("(2026-W50)")).toBeLessThan(md.indexOf("(2026-W49)"));
      expect(md).toContain("\n---\n");
      expect(wrapupLogHelper.allToMarkdown({}, "en")).toBe("");
    });
  });

  describe("writeToBackupFolder", () => {
    it("is a silent no-op outside Electron", () => {
      let res = wrapupLogHelper.writeToBackupFolder({ backupEnabled: true, backupFolderPath: "/tmp/x" }, "2026-W50", {}, "en");
      expect(res.ok).toBe(false);
    });
  });
});

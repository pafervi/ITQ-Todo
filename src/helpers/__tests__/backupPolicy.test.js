import { describe, it, expect } from "vitest";
import moment from "moment";
import backupPolicy from "../backupPolicy";

const config = { backupEnabled: true, backupFolderPath: "/bk", lastBackupDate: "2026-12-10" };
const at = (iso) => moment(iso);

describe("dueForDailyBackup", () => {
  it("runs after 14:00 when today has no backup yet", () => {
    expect(backupPolicy.dueForDailyBackup(config, at("2026-12-11T15:00:00"), 0)).toBe(true);
  });

  it("waits until 14:00", () => {
    expect(backupPolicy.dueForDailyBackup(config, at("2026-12-11T13:59:00"), 0)).toBe(false);
  });

  it("does not run twice on the same day once it succeeded", () => {
    let done = { ...config, lastBackupDate: "2026-12-11" };
    expect(backupPolicy.dueForDailyBackup(done, at("2026-12-11T18:00:00"), 0)).toBe(false);
  });

  it("is off without the switch or without a folder", () => {
    expect(backupPolicy.dueForDailyBackup({ ...config, backupEnabled: false }, at("2026-12-11T15:00:00"), 0)).toBe(false);
    expect(backupPolicy.dueForDailyBackup({ ...config, backupFolderPath: "" }, at("2026-12-11T15:00:00"), 0)).toBe(false);
    expect(backupPolicy.dueForDailyBackup(null, at("2026-12-11T15:00:00"), 0)).toBe(false);
  });

  it("retries a failed attempt only after the retry delay", () => {
    let t0 = at("2026-12-11T15:00:00");
    let soon = t0.clone().add(60, "seconds");
    let later = t0.clone().add(backupPolicy.RETRY_MS + 1000, "milliseconds");
    expect(backupPolicy.dueForDailyBackup(config, soon, t0.valueOf())).toBe(false);
    expect(backupPolicy.dueForDailyBackup(config, later, t0.valueOf())).toBe(true);
  });
});

describe("backupIsNewer", () => {
  it("allows the import when the backup is newer than the last local change", () => {
    expect(backupPolicy.backupIsNewer(2000, 1000)).toBe(true);
  });

  it("blocks it when the local data changed after the backup", () => {
    expect(backupPolicy.backupIsNewer(1000, 2000)).toBe(false);
    expect(backupPolicy.backupIsNewer(1000, 1000)).toBe(false);
  });

  it("allows it when the local change time is unknown", () => {
    expect(backupPolicy.backupIsNewer(1000, 0)).toBe(true);
    expect(backupPolicy.backupIsNewer(1000, undefined)).toBe(true);
  });
});

describe("file name helpers", () => {
  it("keeps only .wtdb files", () => {
    expect(backupPolicy.backupFileNames(["a.wtdb", "b.WTDB", "c.wtdb.tmp", ".hidden.wtdb", "pre-import", "x.json"])).toEqual([
      "a.wtdb",
      "b.WTDB",
    ]);
    expect(backupPolicy.backupFileNames(null)).toEqual([]);
  });

  it("prunes the oldest safety copies and nothing else", () => {
    let names = [];
    for (let i = 1; i <= 8; i++) names.push("LatticeTodoBeforeImport-2026121" + i + "-100000.wtdb");
    names.push("LatticeTodoBackup-2026-12-01.wtdb");
    let pruned = backupPolicy.safetyCopiesToPrune(names, 5);
    expect(pruned).toEqual([
      "LatticeTodoBeforeImport-20261211-100000.wtdb",
      "LatticeTodoBeforeImport-20261212-100000.wtdb",
      "LatticeTodoBeforeImport-20261213-100000.wtdb",
    ]);
    expect(backupPolicy.safetyCopiesToPrune(names.slice(0, 3), 5)).toEqual([]);
  });
});

describe("local save marker", () => {
  it("reads 0 when storage is not available", () => {
    expect(backupPolicy.readLastLocalSave()).toBe(0);
    expect(() => backupPolicy.markLocalSave(5)).not.toThrow();
  });
});

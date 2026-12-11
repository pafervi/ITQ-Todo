// Pure decisions around the backup folder, kept apart from the file system
// code in exportTool.js so they can be unit-tested.

export const BACKUP_HOUR = 14; // the daily backup runs from this hour on
export const RETRY_MS = 15 * 60 * 1000; // wait this long before retrying a failed backup
export const LAST_SAVE_KEY = "wtdLastSave"; // localStorage: ms of the last local data change
export const SAFETY_KEEP = 5; // pre-import safety copies kept in <backup>/pre-import

// Should the daily backup be attempted now? `now` is a moment (or anything
// with format(), hour() and valueOf()). `lastAttemptMs` is the start of the
// previous attempt in this session (0 if none), so a failed backup is retried
// every RETRY_MS instead of every minute or never.
export function dueForDailyBackup(config, now, lastAttemptMs) {
  if (!config || !config.backupEnabled || !config.backupFolderPath) return false;
  if (config.lastBackupDate === now.format("YYYY-MM-DD")) return false;
  if (now.hour() < BACKUP_HOUR) return false;
  if (lastAttemptMs && now.valueOf() - lastAttemptMs < RETRY_MS) return false;
  return true;
}

// Importing a backup replaces the local data, so it only makes sense when the
// backup file was written after the last local change. An unknown local
// change time (0) allows the import, which is protected by a safety copy.
export function backupIsNewer(backupMtimeMs, lastLocalSaveMs) {
  if (!lastLocalSaveMs) return true;
  return Number(backupMtimeMs) > Number(lastLocalSaveMs);
}

// Names of the .wtdb files in a folder listing, in no particular order.
export function backupFileNames(names) {
  return (names || []).filter((n) => typeof n === "string" && /\.wtdb$/i.test(n) && !n.startsWith("."));
}

// Oldest safety copies to delete so that at most `keep` remain. Names embed a
// sortable timestamp, so sorting by name is sorting by age.
export function safetyCopiesToPrune(names, keep) {
  let limit = keep === undefined ? SAFETY_KEEP : keep;
  let own = backupFileNames(names).filter((n) => n.startsWith("LatticeTodoBeforeImport-")).sort();
  return own.slice(0, Math.max(0, own.length - limit));
}

export function readLastLocalSave() {
  try {
    return Number(localStorage.getItem(LAST_SAVE_KEY)) || 0;
  } catch (e) {
    return 0;
  }
}

export function markLocalSave(ms) {
  try {
    localStorage.setItem(LAST_SAVE_KEY, String(ms || Date.now()));
  } catch (e) {
    /* storage unavailable: the import falls back to the safety copy */
  }
}

export default {
  BACKUP_HOUR,
  RETRY_MS,
  LAST_SAVE_KEY,
  SAFETY_KEEP,
  dueForDailyBackup,
  backupIsNewer,
  backupFileNames,
  safetyCopiesToPrune,
  readLastLocalSave,
  markLocalSave,
};

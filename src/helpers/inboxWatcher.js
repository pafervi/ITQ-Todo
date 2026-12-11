import isElectron from "is-electron";
import inboxHelper from "./inboxHelper";
import platformHelper from "./platformHelper";
import phasedProjectHelper from "./phasedProjectHelper";
import logEntryRepository from "../repositories/logEntryRepository";

// File system side of the inbox (see inboxHelper.js for the folder layout and
// the entry format). The app is the only writer to IndexedDB: Claude only drops
// JSON files, and this module validates them and adds them through the store.
//
// createInboxWatcher takes its dependencies as arguments so the scan logic can
// be tested against a real temporary folder. startInbox wires it to the app.

const SCAN_INTERVAL_MS = 30 * 1000; // fs.watch is unreliable on synced folders
const SETTLE_MS = 1500; // a file touched more recently than this may be half written
const WATCH_DEBOUNCE_MS = 600;

export function createInboxWatcher(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const settleMs = deps.settleMs === undefined ? SETTLE_MS : deps.settleMs;
  const nowMs = deps.nowMs || (() => Date.now());
  const log = deps.log || (() => {});
  let scanning = false;
  let rescanRequested = false; // a scan was asked for while another one was running
  let rescanTimer = null;
  let watchTimer = null;
  let interval = null;
  let watcher = null;

  function dirs(root) {
    return { root: root, inbox: path.join(root, "inbox"), processed: path.join(root, "processed"), rejected: path.join(root, "rejected") };
  }

  function writeAtomic(file, text) {
    let tmp = file + ".tmp";
    fs.writeFileSync(tmp, text, "utf-8");
    fs.renameSync(tmp, file);
  }

  function ensureFolders(root) {
    let d = dirs(root);
    [d.root, d.inbox, d.processed, d.rejected].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
    let readme = path.join(root, "_README.md");
    let text = inboxHelper.readmeText();
    let current = fs.existsSync(readme) ? fs.readFileSync(readme, "utf-8") : null;
    if (current !== text) writeAtomic(readme, text);
    return d;
  }

  // Rewrites _index.json only when its content changed.
  function writeIndex(root, projects) {
    let file = path.join(root, "_index.json");
    let text = JSON.stringify(inboxHelper.buildIndex(projects, deps.appVersion), null, 2) + "\n";
    let current = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null;
    if (current === text) return false;
    writeAtomic(file, text);
    return true;
  }

  function archive(from, toDir, name) {
    let target = path.join(toDir, inboxHelper.archivedName(name, new Date(nowMs())));
    fs.renameSync(from, target);
    return target;
  }

  // Looks at the inbox once. Returns { added, processed, rejected, pending }.
  async function scan(root) {
    let summary = { added: 0, processed: 0, rejected: 0, pending: 0 };
    if (!root) return summary;
    if (scanning) {
      // A file that arrives during a scan must not wait for the next interval.
      rescanRequested = true;
      return summary;
    }
    scanning = true;
    try {
      let d = ensureFolders(root);
      let names = fs.readdirSync(d.inbox).filter(inboxHelper.isInboxFileName).sort();
      for (let name of names) {
        let file = path.join(d.inbox, name);
        let stat;
        try {
          stat = fs.statSync(file);
        } catch (e) {
          continue; // removed while scanning
        }
        if (!stat.isFile()) continue;
        // A file written a moment ago may be half written. A modification
        // time far in the future (clock skew on a synced folder) is not "just
        // written", so it must not hold the file back forever.
        let age = nowMs() - stat.mtimeMs;
        if (settleMs > 0 && age < settleMs && age > -5000) {
          summary.pending++;
          continue;
        }
        if (stat.size > inboxHelper.MAX_FILE_BYTES) {
          let moved = archive(file, d.rejected, name);
          fs.writeFileSync(moved + ".reason.txt", "File rejected: larger than " + inboxHelper.MAX_FILE_BYTES + " bytes\n", "utf-8");
          summary.rejected++;
          continue;
        }
        let text = fs.readFileSync(file, "utf-8");
        let ctx = await deps.loadContext();
        ctx.now = new Date(nowMs());
        let result = inboxHelper.processPayload(text, ctx);
        if (result.accepted.length) {
          let ok = await deps.addEntries(result.accepted);
          if (!ok) {
            // Could not save: leave the file for the next scan.
            log("[inbox] could not save entries from " + name);
            continue;
          }
          summary.added += result.accepted.length;
        }
        let nothingAdded = !result.accepted.length;
        let onlyDuplicates = nothingAdded && result.duplicates > 0 && !result.errors.length && !result.fileError;
        if (nothingAdded && !onlyDuplicates) {
          let moved = archive(file, d.rejected, name);
          fs.writeFileSync(moved + ".reason.txt", inboxHelper.reasonText(result), "utf-8");
          summary.rejected++;
        } else {
          let moved = archive(file, d.processed, name);
          if (result.errors.length) {
            // Partly added: say which entries were skipped.
            fs.writeFileSync(moved + ".reason.txt", inboxHelper.reasonText(result), "utf-8");
          }
          summary.processed++;
        }
      }
    } catch (e) {
      log("[inbox] " + (e && e.message));
    } finally {
      scanning = false;
    }
    if (summary.pending) {
      // Retry soon, once the files have settled.
      clearTimeout(rescanTimer);
      rescanTimer = setTimeout(() => scan(root), settleMs + 500);
    } else if (rescanRequested) {
      rescanRequested = false;
      clearTimeout(rescanTimer);
      rescanTimer = setTimeout(() => scan(root), 50);
    }
    rescanRequested = false;
    return summary;
  }

  function start(root) {
    stop();
    if (!root) return false;
    try {
      let d = ensureFolders(root);
      try {
        watcher = fs.watch(d.inbox, () => {
          clearTimeout(watchTimer);
          watchTimer = setTimeout(() => scan(root), WATCH_DEBOUNCE_MS);
        });
        watcher.on("error", () => {});
      } catch (e) {
        watcher = null; // the interval below still covers it
      }
      interval = setInterval(() => scan(root), SCAN_INTERVAL_MS);
      scan(root);
      return true;
    } catch (e) {
      log("[inbox] cannot start: " + (e && e.message));
      return false;
    }
  }

  function stop() {
    clearTimeout(rescanTimer);
    clearTimeout(watchTimer);
    if (interval) clearInterval(interval);
    interval = null;
    if (watcher) {
      try {
        watcher.close();
      } catch (e) {
        log("[inbox] " + (e && e.message));
      }
    }
    watcher = null;
  }

  return { ensureFolders, writeIndex, scan, start, stop };
}

// ---- App wiring (Electron renderer only) ----

let service = null;
let indexTimer = null;
let unwatchConfig = null;
let savedListener = null;

function resolveRoot(config) {
  if (!config || !config.inboxEnabled || !config.inboxFolderPath) return "";
  if (platformHelper.isForeignPath(config.inboxFolderPath)) return "";
  return inboxHelper.expandHome(config.inboxFolderPath, require("os").homedir());
}

function buildDeps(store, appVersion) {
  async function loadContext() {
    let lists = store.getters.cTodoListIds || [];
    let phased = lists.filter((l) => l && phasedProjectHelper.isPhased(l) && !l.archived);
    for (let l of phased) {
      if (!store.getters.phases[l.listId]) await store.dispatch("loadPhases", l.listId);
      // Entries must be in the store before we add to them: saving the array
      // would otherwise overwrite what is already in the database.
      if (!store.getters.logEntries[l.listId]) await store.dispatch("loadLogEntries", l.listId);
    }
    let projects = inboxHelper.eligibleProjects(lists, store.getters.phases);
    let existing = {};
    projects.forEach((p) => {
      let ids = (store.getters.logEntries[p.projectId] || []).map((e) => e.inboxId).filter(Boolean);
      existing[p.projectId] = new Set(ids);
    });
    return { projects: projects, existingInboxIds: existing };
  }

  async function addEntries(entries) {
    let byProject = {};
    entries.forEach((e) => {
      (byProject[e.projectId] = byProject[e.projectId] || []).push(e);
    });
    let saved = [];
    for (let projectId of Object.keys(byProject)) {
      byProject[projectId].forEach((e) => store.commit("addLogEntry", e));
      let ok = await logEntryRepository.updateAsync(projectId, store.getters.logEntries[projectId] || []);
      if (!ok) {
        // Roll back this project and the ones already saved, so a retry does not duplicate.
        byProject[projectId].forEach((e) => store.commit("removeLogEntry", { projectId: projectId, entryId: e.id }));
        for (let done of saved) {
          done.forEach((e) => store.commit("removeLogEntry", { projectId: e.projectId, entryId: e.id }));
          await logEntryRepository.updateAsync(done[0].projectId, store.getters.logEntries[done[0].projectId] || []);
        }
        return false;
      }
      saved.push(byProject[projectId]);
    }
    return true;
  }

  return {
    fs: require("fs"),
    path: require("path"),
    appVersion: appVersion,
    loadContext: loadContext,
    addEntries: addEntries,
    log: (m) => console.log(m),
  };
}

async function refreshIndex(store, root) {
  if (!service || !root) return;
  try {
    let lists = store.getters.cTodoListIds || [];
    for (let l of lists.filter((x) => x && phasedProjectHelper.isPhased(x) && !x.archived)) {
      if (!store.getters.phases[l.listId]) await store.dispatch("loadPhases", l.listId);
    }
    service.writeIndex(root, inboxHelper.eligibleProjects(lists, store.getters.phases));
  } catch (e) {
    console.log("[inbox] index: " + (e && e.message));
  }
}

function restart(store, appVersion) {
  if (service) service.stop();
  service = null;
  let root = resolveRoot(store.getters.config);
  if (!root) return;
  service = createInboxWatcher(buildDeps(store, appVersion));
  if (service.start(root)) refreshIndex(store, root);
}

// Call once from App.vue after the stores are loaded. Safe to call outside
// Electron (does nothing). Restarts itself when the settings change.
export function startInbox(store, appVersion) {
  if (!isElectron()) return;
  stopInbox();
  restart(store, appVersion);
  unwatchConfig = store.watch(
    (state, getters) => String(getters.config.inboxEnabled) + "|" + String(getters.config.inboxFolderPath),
    () => restart(store, appVersion)
  );
  // Every save in the app fires wtd-saved: refresh _index.json (debounced; it
  // only rewrites the file if projects or phases actually changed).
  savedListener = () => {
    clearTimeout(indexTimer);
    indexTimer = setTimeout(() => refreshIndex(store, resolveRoot(store.getters.config)), 2000);
  };
  window.addEventListener("wtd-saved", savedListener);
}

export function stopInbox() {
  if (service) service.stop();
  service = null;
  clearTimeout(indexTimer);
  if (unwatchConfig) unwatchConfig();
  unwatchConfig = null;
  if (savedListener) window.removeEventListener("wtd-saved", savedListener);
  savedListener = null;
}

export default { createInboxWatcher, startInbox, stopInbox };

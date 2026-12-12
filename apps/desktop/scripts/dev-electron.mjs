import { spawn, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import { join } from "node:path";

import {
  buildDevRootArgument,
  buildDevRootCleanupPattern,
  desktopDir,
  resolveElectronLaunchCommand,
} from "./electron-launcher.mjs";
import { waitForResources } from "./wait-for-resources.mjs";

const port = Number(process.env.ELECTRON_RENDERER_PORT ?? 5733);
const devServerUrl = `http://localhost:${port}`;
const requiredFiles = [
  "dist-electron/main.js",
  "dist-electron/preload.js",
  "../server/dist/bin.mjs",
];
const watchedDirectories = [
  { directory: "dist-electron", files: new Set(["main.js", "preload.js"]) },
  { directory: "../server/dist", files: new Set(["bin.mjs"]) },
];
// Electron's quit path waits up to 7s for the backend to stop; give it that before SIGKILL.
const forcedShutdownTimeoutMs = 7_500;
const restartDebounceMs = 120;
const quickExitWindowMs = 10_000;
const maxQuickExits = 3;
let quickExits = 0;
let rebuildGeneration = 0;
const childTreeGracePeriodMs = 1_200;
// Sampled before anything async, so a parent that dies during startup is still noticed.
const parentPid = process.ppid;
const parentWatchIntervalMs = 1_000;

await waitForResources({
  baseDir: desktopDir,
  files: requiredFiles,
  tcpPort: port,
});

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;

let shuttingDown = false;
let restartTimer = null;
let currentApp = null;
let restartQueue = Promise.resolve();
const expectedExits = new WeakSet();
const watchers = [];

function killChildTreeByPid(pid, signal) {
  if (process.platform === "win32" || typeof pid !== "number") {
    return;
  }

  spawnSync("pkill", [`-${signal}`, "-P", String(pid)], { stdio: "ignore" });
}

function cleanupStaleDevApps() {
  if (process.platform === "win32") {
    return;
  }

  spawnSync("pkill", ["-f", "--", buildDevRootCleanupPattern(desktopDir)], { stdio: "ignore" });
}

function startApp() {
  if (shuttingDown || currentApp !== null) {
    return;
  }

  const electronCommand = resolveElectronLaunchCommand(
    [buildDevRootArgument(desktopDir), "dist-electron/main.js", "--piedpiper-dev-supervised"],
    { development: true },
  );
  const app = spawn(electronCommand.electronPath, electronCommand.args, {
    cwd: desktopDir,
    env: {
      ...childEnv,
      VITE_DEV_SERVER_URL: devServerUrl,
    },
    stdio: "inherit",
  });

  currentApp = app;

  const started = Date.now();
  const generation = rebuildGeneration;
  function onExit(abnormal) {
    // Node may report both error and exit for the same failed launch.
    if (currentApp !== app) return;
    currentApp = null;
    if (!abnormal || shuttingDown || expectedExits.has(app) || generation !== rebuildGeneration)
      return;
    quickExits = Date.now() - started < quickExitWindowMs ? quickExits + 1 : 0;
    if (quickExits >= maxQuickExits) {
      console.warn("[desktop] Repeated early exits. Waiting for a rebuild.");
      return;
    }
    scheduleRestart(quickExits ? 1000 * 2 ** (quickExits - 1) : restartDebounceMs);
  }
  app.once("error", () => onExit(true));
  app.once("exit", (code, signal) => onExit(signal !== null || code !== 0));
}

async function stopApp() {
  const app = currentApp;
  if (!app) {
    return;
  }

  currentApp = null;
  expectedExits.add(app);

  await new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      resolve();
    };

    app.once("exit", finish);
    app.kill("SIGTERM");
    killChildTreeByPid(app.pid, "TERM");

    setTimeout(() => {
      if (settled) {
        return;
      }

      app.kill("SIGKILL");
      killChildTreeByPid(app.pid, "KILL");
      finish();
    }, forcedShutdownTimeoutMs).unref();
  });
}

function scheduleRestart(delay = restartDebounceMs) {
  if (shuttingDown) {
    return;
  }

  if (restartTimer) {
    clearTimeout(restartTimer);
  }

  restartTimer = setTimeout(() => {
    restartTimer = null;
    restartQueue = restartQueue
      .catch(() => undefined)
      .then(async () => {
        await stopApp();
        if (!shuttingDown) {
          startApp();
        }
      });
  }, delay);
}

function startWatchers() {
  for (const { directory, files } of watchedDirectories) {
    const watcher = watch(
      join(desktopDir, directory),
      { persistent: true },
      (_eventType, filename) => {
        if (typeof filename !== "string" || !files.has(filename)) {
          return;
        }

        rebuildGeneration++;
        quickExits = 0;
        scheduleRestart();
      },
    );

    watchers.push(watcher);
  }
}

function killChildTree(signal) {
  if (process.platform === "win32") {
    return;
  }

  // Kill direct children as a final fallback in case normal shutdown leaves stragglers.
  spawnSync("pkill", [`-${signal}`, "-P", String(process.pid)], { stdio: "ignore" });
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  for (const watcher of watchers) {
    watcher.close();
  }

  await stopApp();
  killChildTree("TERM");
  await new Promise((resolve) => {
    setTimeout(resolve, childTreeGracePeriodMs);
  });
  killChildTree("KILL");

  process.exit(exitCode);
}

startWatchers();
cleanupStaleDevApps();
startApp();

process.once("SIGINT", () => {
  void shutdown(130);
});
process.once("SIGTERM", () => {
  void shutdown(143);
});
process.once("SIGHUP", () => {
  void shutdown(129);
});
// A parent killed without forwarding a signal leaves us reparented (to a subreaper on Linux, not
// necessarily PID 1), and nothing else would ever stop the restart loop. This only notices the
// death of our direct parent, which `bun run --parallel` is (no shell in between). Windows never
// reparents, and reading process.ppid there snapshots the process table.
if (process.platform !== "win32") {
  setInterval(() => {
    if (process.ppid !== parentPid) {
      void shutdown(129);
    }
  }, parentWatchIntervalMs).unref();
}

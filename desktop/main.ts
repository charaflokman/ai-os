/**
 * Amadeus Desktop — Electron main process.
 *
 * Window lifecycle + the only wiring between ipcMain and the pure dispatch
 * table. The renderer is loaded from a local file only. No remote content,
 * no webview, no generic IPC passthrough, no window.open, no navigation
 * away from the local renderer.
 */

import { app, BrowserWindow, ipcMain } from "electron";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopService } from "./service/appService.ts";
import { dispatch, parseInvokePayload, IPC_CHANNEL } from "./ipc/handlers.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const isDev = !app.isPackaged;
const smokeMode = process.argv.includes("--smoke");

/** Project root: explicit override (AIOS_ROOT) or the working directory. */
const projectRoot = process.env.AIOS_ROOT ? resolve(process.env.AIOS_ROOT) : process.cwd();

const service = new DesktopService(projectRoot, "phase2");

let mainWindow: BrowserWindow | null = null;
let smokeFailed = false;

function registerIpc(): void {
  ipcMain.handle(IPC_CHANNEL, async (event, payload: unknown) => {
    if (mainWindow && event.sender !== mainWindow.webContents) {
      return { ok: false, operation: "unknown", error: { code: "VALIDATION_FAILED", message: "untrusted sender" } };
    }
    const parsed = parseInvokePayload(payload);
    if (!parsed) {
      return { ok: false, operation: "unknown", error: { code: "VALIDATION_FAILED", message: "invalid payload" } };
    }
    return dispatch(service, parsed.operation, parsed.params);
  });
}

function lockNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: "Amadeus Desktop",
    backgroundColor: "#10141c",
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  lockNavigation(mainWindow);
  mainWindow.loadFile(join(here, "renderer", "index.html"));
  if (isDev && !smokeMode) {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }
  if (smokeMode) {
    mainWindow.webContents.once("did-finish-load", async () => {
      try {
        await runSmokeAssertions(mainWindow);
      } catch (error) {
        smokeFailed = true;
        console.error("Amadeus Desktop smoke: FAILED:", error);
      }
      console.log(smokeFailed
        ? "Amadeus Desktop smoke: FAILED — release gate not satisfied."
        : "Amadeus Desktop smoke: PASS — renderer loaded, IPC surface present, navigation locked, quitting.");
      setTimeout(() => app.exit(smokeFailed ? 1 : 0), 400);
    });
    mainWindow.webContents.once("did-fail-load", (_event, code, description) => {
      console.error(`Amadeus Desktop smoke: renderer failed to load (${code}: ${description})`);
      process.exitCode = 1;
      app.quit();
    });
  }
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

/** Smoke-time security regression: IPC bridge + navigation + window.open locks. */
async function runSmokeAssertions(window: BrowserWindow): Promise<void> {
  const bridge = await window.webContents.executeJavaScript("typeof window.aios === 'object' && typeof window.aios.systemStatus === 'function' && Object.isFrozen(window.aios)");
  if (!bridge) throw new Error("window.aios bridge missing or not frozen");

  const booted = await window.webContents.executeJavaScript(
    "Boolean(document.querySelectorAll('#nav a').length) && typeof window.AIOS_ICONS === 'object'"
  );
  if (!booted) throw new Error("renderer did not boot: navigation is empty (a startup script likely crashed)");

  const paletteOk = await window.webContents.executeJavaScript(`(() => {
    const btn = document.getElementById("tb-palette");
    if (!btn) return "no palette button";
    btn.click();
    const palette = document.getElementById("palette");
    const items = document.querySelectorAll("#palette-list .palette-item").length;
    const opened = palette && !palette.classList.contains("hidden") && items > 0;
    const backdrop = document.getElementById("palette-backdrop");
    if (backdrop) backdrop.click();
    return opened ? true : "palette did not open with actions";
  })()`);
  if (paletteOk !== true) throw new Error(`command palette: ${paletteOk}`);

  const themeOk = await window.webContents.executeJavaScript(`(() => {
    const before = document.documentElement.classList.contains("light");
    document.getElementById("tb-theme").click();
    const after = document.documentElement.classList.contains("light");
    document.getElementById("tb-theme").click();
    return (before !== after) ? true : "theme toggle had no effect";
  })()`);
  if (themeOk !== true) throw new Error(`theme toggle: ${themeOk}`);

  const appInfo = await window.webContents.executeJavaScript("window.aios.appInfo()");
  if (!appInfo || typeof appInfo.root !== "string") throw new Error("appInfo over IPC failed");
  if (process.env.AIOS_ROOT && appInfo.root !== resolve(process.env.AIOS_ROOT)) {
    throw new Error(`AIOS_ROOT was not honored (expected ${resolve(process.env.AIOS_ROOT)}, got ${appInfo.root})`);
  }

  const status = await window.webContents.executeJavaScript("window.aios.systemStatus()");
  if (!status || typeof status.health !== "string") throw new Error("systemStatus over IPC failed");

  const openDenied = await window.webContents.executeJavaScript("(window.open('https://example.com') === null)");
  if (!openDenied) throw new Error("window.open was not denied");

  const urlBefore = await window.webContents.executeJavaScript("location.href");
  await window.webContents.executeJavaScript("location.href = 'file:///C:/Windows/win.ini'").catch(() => undefined);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 600));
  const urlAfter = await window.webContents.executeJavaScript("location.href");
  if (urlAfter !== urlBefore) throw new Error(`navigation was not prevented (${urlBefore} -> ${urlAfter})`);
}

app.whenReady().then(async () => {
  try {
    await service.start();
  } catch (error) {
    console.error("Amadeus Desktop: failed to start Core:", error);
  }
  registerIpc();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  mainWindow = null;
});

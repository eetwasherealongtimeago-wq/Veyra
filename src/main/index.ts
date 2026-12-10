import { hostname } from 'node:os';
import { app, ipcMain, shell, session, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { registerSchemes, handleProtocols, isolationHeaders } from './protocols';
import { createMainWindow, mainWindow, registerWindowIpc } from './window';
import { registerSettingsIpc } from './services/settings';
import { registerFileIpc } from './services/files';
import { paths } from './paths';
import { log } from './log';
import { selfTest, prepareSelfTest, runSelfTest } from './selftest';
import { startUninstall, uninstallTarget } from './uninstall';

const smoke = process.argv.includes('--smoke');

// GPU / media flags: prefer hardware paths everywhere.
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer,PlatformHEVCDecoderSupport,Vulkan');
app.commandLine.appendSwitch('enable-unsafe-webgpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
// With no usable GPU (virtual machines, remote sessions) let WebGL fall back to
// SwiftShader instead of failing; Veyra loads only its own pages, so the JIT
// renderer isn't exposed to web content. The UI says when this happens.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
// No background calls to Google component/update servers: Veyra makes no network requests you didn't ask for.
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');
if (process.env.VEYRA_USER_DATA) app.setPath('userData', process.env.VEYRA_USER_DATA);
prepareSelfTest();

// `Veyra --uninstall [--purge]`: the same removal as Settings, Uninstall, for scripts and CI.
if (process.argv.includes('--uninstall')) {
  try {
    if (!app.requestSingleInstanceLock()) throw new Error('Veyra is running. Quit it, then run this again.');
    const note = startUninstall(process.argv.includes('--purge'));
    process.stdout.write(`Removing Veyra. Your projects and media are kept.\n${note ? `${note}\n` : ''}`);
    app.exit(0);
  } catch (e) {
    process.stderr.write(`Veyra could not uninstall: ${(e as Error).message}\n`);
    app.exit(1);
  }
}

registerSchemes();

// Spell-check is off everywhere (editing fields are names and titles), and Chromium
// must never fetch Hunspell dictionaries from Google: point its downloader at a local
// port that refuses, so a stray request can't leave the machine. (No-op on macOS.)
app.on('session-created', (s) => {
  s.setSpellCheckerEnabled(false);
  s.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
});

if (!smoke && !selfTest && !process.env.VEYRA_ALLOW_MULTI && !app.requestSingleInstanceLock()) {
  app.quit();
}

const pendingOpen: string[] = [];
function openFileFromOS(path: string) {
  if (!/\.(veyra|veyrapack|veyraphoto)$/i.test(path)) return;
  if (mainWindow && !mainWindow.webContents.isLoading()) mainWindow.webContents.send('app:openFile', path);
  else pendingOpen.push(path);
}
app.on('open-file', (e, path) => {
  e.preventDefault();
  openFileFromOS(path);
});
for (const arg of process.argv.slice(1)) if (/\.(veyra|veyrapack|veyraphoto)$/i.test(arg)) pendingOpen.push(arg);
app.on('second-instance', (_e, argv) => {
  for (const arg of argv.slice(1)) openFileFromOS(arg);
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

process.on('uncaughtException', (err) => log('error', 'uncaughtException', err));
process.on('unhandledRejection', (err) => log('error', 'unhandledRejection', err));

const ready = { at: 0 };

function registerAppIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    userData: paths.userData,
    cacheDir: paths.cache(''),
    documents: app.getPath('documents'),
    videos: (() => { try { return app.getPath('videos'); } catch { return app.getPath('documents'); } })(),
    isPackaged: app.isPackaged,
    hostname: hostname(),
    smoke,
  }));
  ipcMain.handle('app:openExternal', (_e, url: string) => {
    if (/^(https?:|mailto:)/.test(url)) return shell.openExternal(url);
  });
  ipcMain.handle('app:showItemInFolder', (_e, path: string) => shell.showItemInFolder(path));
  ipcMain.handle('app:relaunch', () => {
    app.relaunch();
    app.exit(0);
  });
  ipcMain.handle('app:quit', () => mainWindow?.close());
  ipcMain.handle('app:uninstallTarget', () => uninstallTarget());
  ipcMain.handle('app:uninstall', (_e, purge: boolean) => {
    startUninstall(purge);
    log('info', `uninstalling${purge ? ' with settings and caches' : ''}`);
    setTimeout(() => app.exit(0), 300);
  });
  ipcMain.on('app:log', (_e, level: 'info' | 'warn' | 'error', message: string) => log(level, `[renderer] ${message}`));
  ipcMain.on('app:ready', (e) => {
    ready.at = Date.now();
    if (selfTest) {
      const w = BrowserWindow.fromWebContents(e.sender);
      if (w) setTimeout(() => void runSelfTest(w), 1500);
      return;
    }
    void import('./services/updater').then((u) => u.markHealthy());
    for (const p of pendingOpen.splice(0)) e.sender.send('app:openFile', p);
  });
}

app.whenReady().then(async () => {
  const rendererDir = join(__dirname, '../renderer');
  handleProtocols(rendererDir);

  // Cross-origin isolation for the dev server too (SharedArrayBuffer, precise timers).
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const headers = { ...details.responseHeaders };
    if (details.url.startsWith('http://localhost')) {
      for (const [k, v] of Object.entries(isolationHeaders)) headers[k] = [v];
    }
    cb({ responseHeaders: headers });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'media'].includes(permission));
  });

  registerAppIpc();
  registerWindowIpc();
  registerSettingsIpc();
  registerFileIpc();
  const services = await import('./services/registry');
  await services.registerServices();

  createMainWindow();
  log('info', `Veyra ${app.getVersion()} started (${process.platform}/${process.arch}, electron ${process.versions.electron})`);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

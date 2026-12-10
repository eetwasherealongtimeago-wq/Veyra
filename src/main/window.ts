import { app, BrowserWindow, Menu, ipcMain, shell, screen, type MenuItemConstructorOptions } from 'electron';
import { join } from 'node:path';
import type { MenuItemSpec } from '@shared/ipc';
import { APP_SCHEME } from './protocols';
import { getSettings, setSettings } from './services/settings';
import { log } from './log';

export let mainWindow: BrowserWindow | null = null;
let quitConfirmed = false;

export function createMainWindow(): BrowserWindow {
  const saved = getSettings()['window.bounds'] as { x: number; y: number; width: number; height: number; maximized?: boolean } | undefined;
  const area = screen.getPrimaryDisplay().workAreaSize;
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: saved?.width ?? Math.min(1680, area.width),
    height: saved?.height ?? Math.min(1020, area.height),
    x: saved?.x,
    y: saved?.y,
    minWidth: 1100,
    minHeight: 680,
    show: false,
    backgroundColor: '#151515',
    title: 'Veyra',
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: isMac ? { x: 12, y: 11 } : undefined,
    titleBarOverlay: isMac ? undefined : { color: '#181818', symbolColor: '#a6a6a6', height: 34 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
      v8CacheOptions: 'bypassHeatCheck',
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  mainWindow = win;
  if (saved?.maximized) win.maximize();

  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden') && !process.argv.includes('--self-test')) win.show();
  });

  const persistBounds = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const b = win.getNormalBounds();
    setSettings({ 'window.bounds': { ...b, maximized: win.isMaximized() } });
  };
  win.on('resized', persistBounds);
  win.on('moved', persistBounds);
  win.on('maximize', persistBounds);
  win.on('unmaximize', persistBounds);

  // Ask the renderer to flush/confirm unsaved work before closing.
  win.on('close', (e) => {
    if (quitConfirmed) return;
    e.preventDefault();
    win.webContents.send('app:beforeQuit');
    // Safety net: if the renderer is hung, allow closing after a timeout.
    setTimeout(() => {
      if (!quitConfirmed && !win.isDestroyed() && win.webContents.isCrashed()) {
        quitConfirmed = true;
        win.close();
      }
    }, 4000);
  });
  win.on('closed', () => {
    mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${APP_SCHEME}:`) && !url.startsWith('http://localhost')) e.preventDefault();
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    log('error', 'renderer gone', details);
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) {
      // Reload: the renderer will offer crash recovery from the journal on start.
      setTimeout(() => !win.isDestroyed() && win.webContents.reload(), 500);
    }
  });
  win.webContents.on('console-message', (event) => {
    const e = event as unknown as { level: string | number; message: string; sourceId?: string; lineNumber?: number };
    if (process.env.VEYRA_VERBOSE || e.level === 'error' || e.level === 3) {
      log(e.level === 'error' || e.level === 3 ? 'error' : 'info', `[renderer] ${e.message} (${e.sourceId ?? ''}:${e.lineNumber ?? ''})`);
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadURL(`${APP_SCHEME}://app/index.html`);
  }
  return win;
}

export function confirmQuit(): void {
  quitConfirmed = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  else app.quit();
}

function toTemplate(spec: MenuItemSpec[], send: (cmd: string) => void): MenuItemConstructorOptions[] {
  return spec.map((item): MenuItemConstructorOptions => {
    if (item.type === 'separator') return { type: 'separator' };
    if (item.role) return { role: item.role as MenuItemConstructorOptions['role'], label: item.label };
    if (item.submenu) return { label: item.label, submenu: toTemplate(item.submenu, send) };
    return {
      label: item.label,
      type: item.type === 'checkbox' ? 'checkbox' : 'normal',
      checked: item.checked,
      enabled: item.enabled ?? true,
      // Only modifier shortcuts go to the native menu; bare keys stay in the renderer so typing works.
      accelerator: item.accelerator && /(Cmd|Ctrl|Alt|Option|CommandOrControl|Command|Control)\+/.test(item.accelerator) ? item.accelerator : undefined,
      click: () => item.command && send(item.command),
    };
  });
}

export function registerWindowIpc(): void {
  ipcMain.on('window:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
  ipcMain.on('window:toggleMaximize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  ipcMain.on('window:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());
  ipcMain.on('window:toggleFullscreen', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.setFullScreen(!w.isFullScreen());
  });
  ipcMain.handle('window:isMaximized', (e) => BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false);
  ipcMain.on('app:setTitle', (e, title: string) => BrowserWindow.fromWebContents(e.sender)?.setTitle(title));
  ipcMain.on('app:setDocumentEdited', (e, edited: boolean) => {
    if (process.platform === 'darwin') BrowserWindow.fromWebContents(e.sender)?.setDocumentEdited(edited);
  });
  ipcMain.on('app:confirmQuit', () => confirmQuit());
  ipcMain.on('app:nativeEdit', (e, action: string) => {
    const wc = e.sender;
    switch (action) {
      case 'undo': wc.undo(); break;
      case 'redo': wc.redo(); break;
      case 'cut': wc.cut(); break;
      case 'copy': wc.copy(); break;
      case 'paste': wc.paste(); break;
      case 'selectAll': wc.selectAll(); break;
      case 'delete': wc.delete(); break;
    }
  });
  ipcMain.on('app:setMenu', (e, spec: MenuItemSpec[]) => {
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null);
      return;
    }
    const send = (cmd: string) => e.sender.send('app:menuCommand', cmd);
    const template: MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { label: 'About Veyra', click: () => send('app.about') },
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'Cmd+,', click: () => send('app.settings') },
          { label: 'Check for Updates…', click: () => send('app.checkUpdates') },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { label: 'Quit Veyra', accelerator: 'Cmd+Q', click: () => mainWindow?.close() },
        ],
      },
      ...toTemplate(spec, send),
      { role: 'windowMenu' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  });
}

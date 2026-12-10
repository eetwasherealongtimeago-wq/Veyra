import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { VeyraAPI } from '../shared/ipc';

const MEDIA_SCHEME = 'veyra-media';

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/** invoke() that rethrows main-process errors with their own message (without Electron's "Error invoking remote method" prefix). */
const inv = (channel: string, ...args: unknown[]): Promise<any> =>
  ipcRenderer.invoke(channel, ...args).catch((e: Error) => {
    throw new Error(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''));
  });

const api: VeyraAPI = {
  app: {
    info: () => inv('app:info'),
    openExternal: (url) => inv('app:openExternal', url),
    showItemInFolder: (path) => inv('app:showItemInFolder', path),
    relaunch: () => inv('app:relaunch'),
    quit: () => inv('app:quit'),
    uninstallTarget: () => inv('app:uninstallTarget'),
    uninstall: (purge) => inv('app:uninstall', purge),
    setTitle: (t) => ipcRenderer.send('app:setTitle', t),
    setDocumentEdited: (e) => ipcRenderer.send('app:setDocumentEdited', e),
    onMenuCommand: (cb) => on('app:menuCommand', cb),
    onBeforeQuit: (cb) => on('app:beforeQuit', cb),
    confirmQuit: () => ipcRenderer.send('app:confirmQuit'),
    log: (level, message) => ipcRenderer.send('app:log', level, message),
    reportReady: () => ipcRenderer.send('app:ready'),
    setMenu: (menu) => ipcRenderer.send('app:setMenu', menu),
    nativeEdit: (action) => ipcRenderer.send('app:nativeEdit', action),
    onOpenFile: (cb) => on('app:openFile', cb),
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggleMaximize'),
    close: () => ipcRenderer.send('window:close'),
    toggleFullscreen: () => ipcRenderer.send('window:toggleFullscreen'),
    isMaximized: () => inv('window:isMaximized'),
  },
  dialog: {
    openFiles: (o) => inv('dialog:openFiles', o),
    saveFile: (o) => inv('dialog:saveFile', o),
    message: (o) => inv('dialog:message', o),
  },
  fs: {
    stat: (p) => inv('fs:stat', p),
    readText: (p) => inv('fs:readText', p),
    writeText: (p, t) => inv('fs:writeText', p, t),
    readBinary: (p) => inv('fs:readBinary', p),
    writeBinary: (p, d) => inv('fs:writeBinary', p, d),
    list: (d) => inv('fs:list', d),
    mkdir: (p) => inv('fs:mkdir', p),
    remove: (p) => inv('fs:remove', p),
    fingerprint: (p) => inv('fs:fingerprint', p),
    openWrite: (p) => inv('fs:openWrite', p),
    write: (h, d, pos) => inv('fs:write', h, d, pos),
    closeWrite: (h) => inv('fs:closeWrite', h),
    rename: (a, b) => inv('fs:rename', a, b),
    cacheDir: (k) => inv('fs:cacheDir', k),
    findFile: (n, r, o) => inv('fs:findFile', n, r, o),
    mediaUrl: (p) => `${MEDIA_SCHEME}://file/${encodeURIComponent(p)}`,
    pathForFile: (f) => webUtils.getPathForFile(f),
  },
  media: {
    probe: (p) => inv('media:probe', p),
    ffmpeg: () => inv('media:ffmpeg'),
    transcode: (o) => inv('media:transcode', o),
    cancelJob: (id) => inv('media:cancelJob', id),
    onJobProgress: (cb) => on('media:jobProgress', cb),
    pipeStart: (o) => inv('media:pipeStart', o),
    pipeWrite: (id, d) => inv('media:pipeWrite', id, d),
    pipeEnd: (id) => inv('media:pipeEnd', id),
    decodeCheck: (o) => inv('media:decodeCheck', o),
  },
  project: {
    save: (o) => inv('project:save', o),
    load: (p) => inv('project:load', p),
    peek: (p) => inv('project:peek', p),
    recent: () => inv('project:recent'),
    addRecent: (p, n) => inv('project:addRecent', p, n),
    removeRecent: (p) => inv('project:removeRecent', p),
    versions: (id) => inv('project:versions', id),
    readVersion: (id, v) => inv('project:readVersion', id, v),
    snapshot: (o) => inv('project:snapshot', o),
    journalBegin: (o) => inv('project:journalBegin', o),
    journalAppend: (id, lines) => inv('project:journalAppend', id, lines),
    journalClear: (id) => inv('project:journalClear', id),
    recoveryCandidates: () => inv('project:recoveryCandidates'),
    readRecovery: (id) => inv('project:readRecovery', id),
    discardRecovery: (id) => inv('project:discardRecovery', id),
  },
  settings: {
    get: () => inv('settings:get'),
    set: (p) => inv('settings:set', p),
  },
  photo: {
    save: (o) => inv('photo:save', o),
    open: (p) => inv('photo:open', p),
    document: (p) => inv('photo:document', p),
    info: (p) => inv('photo:info', p),
    rasterDir: (id) => inv('photo:rasterDir', id),
    onChanged: (cb) => on('media:changed', cb),
  },
  ai: {
    status: () => inv('ai:status'),
    download: (id) => inv('ai:download', id),
    cancel: (id) => inv('ai:cancel', id),
    remove: (id) => inv('ai:remove', id),
    removeAll: () => inv('ai:removeAll'),
    clearCache: () => inv('ai:clearCache'),
    paths: () => inv('ai:paths'),
    onStatus: (cb) => on('ai:status', cb),
  },
  updater: {
    state: () => inv('updater:state'),
    check: (o) => inv('updater:check', o),
    download: (tag) => inv('updater:download', tag),
    install: () => inv('updater:install'),
    rollback: () => inv('updater:rollback'),
    onState: (cb) => on('updater:state', cb),
  },
  share: {
    pack: (o) => inv('share:pack', o),
    unpack: (o) => inv('share:unpack', o),
    inspect: (p) => inv('share:inspect', p),
    lanStart: (n) => inv('share:lanStart', n),
    lanStop: () => inv('share:lanStop'),
    lanPeers: () => inv('share:lanPeers'),
    lanSend: (id, p) => inv('share:lanSend', id, p),
    lanAccept: (id, a) => inv('share:lanAccept', id, a),
    onLanEvent: (cb) => on('share:lanEvent', cb),
    githubStatus: () => inv('share:githubStatus'),
    githubOptions: () => inv('share:githubOptions'),
    githubTokenLogin: (t) => inv('share:githubTokenLogin', t),
    githubBeginLogin: () => inv('share:githubBeginLogin'),
    githubCompleteLogin: () => inv('share:githubCompleteLogin'),
    githubLogout: () => inv('share:githubLogout'),
    githubPush: (o) => inv('share:githubPush', o),
    githubList: () => inv('share:githubList'),
    githubPull: (o) => inv('share:githubPull', o),
  },
};

contextBridge.exposeInMainWorld('veyra', api);

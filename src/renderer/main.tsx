import { createRoot } from 'react-dom/client';
import './styles/base.css';
import './styles/ui.css';
import './styles/app.css';
import { App } from './app/App';
import { loadSettings } from './state/settings';
import { initSession, startup } from './services/session';
import { installShortcuts } from './services/commands';
import { initLan } from './services/lan';
import { initUpdates } from './services/updates';
import { initGpuCheck } from './services/gpu';

async function boot() {
  const info = await window.veyra.app.info();
  if (info.smoke) {
    // Automated tests drive the app through this handle (only with --smoke).
    const [{ store }, { useEditor }, { transports }, { viewerEngine }, ai, rasters, session, photo, media, { usePhoto }, selection, { defaultGradeNode }, photoAi, raw] = await Promise.all([
      import('./state/project'),
      import('./state/editor'),
      import('./services/transport'),
      import('./panels/Viewer'),
      import('./services/ai'),
      import('./photo/raster'),
      import('./services/session'),
      import('./services/photo'),
      import('./services/media'),
      import('./photo/state'),
      import('./photo/selection'),
      import('@core/factory'),
      import('./photo/ai'),
      import('./photo/raw'),
    ]);
    Object.assign(window, { __veyra: { store, useEditor, transports, viewerEngine, ai, rasters, session, photo, media, usePhoto, selection, defaultGradeNode, photoAi, raw } });
  }
  await loadSettings();
  initSession();
  installShortcuts();
  initLan();
  initUpdates();
  createRoot(document.getElementById('root')!).render(
<App />
  );
  window.veyra.app.reportReady();
  initGpuCheck(info.smoke);
  await startup();
}

boot().catch((err) => {
  window.veyra.app.log('error', `Startup failed: ${(err as Error).stack ?? String(err)}`);
  const root = document.getElementById('root')!;
  root.textContent = '';
  const box = document.createElement('pre');
  box.style.cssText = 'margin:24px;color:#ec5b56;font:12px/1.5 system-ui;white-space:pre-wrap';
  box.textContent = `Veyra could not start.\n\n${(err as Error).stack ?? String(err)}`;
  root.append(box);
  window.veyra.app.reportReady();
});

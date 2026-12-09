import { createRoot } from 'react-dom/client';
import './styles/base.css';
import './styles/ui.css';
import './styles/app.css';
import { App } from './app/App';
import { loadSettings } from './state/settings';
import { initSession, startup } from './services/session';
import { installShortcuts } from './services/commands';

async function boot() {
  await loadSettings();
  initSession();
  installShortcuts();
  createRoot(document.getElementById('root')!).render(
<App />
  );
  window.veyra.app.reportReady();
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

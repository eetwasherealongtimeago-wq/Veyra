/** Start screen: shown at launch and after Close project, before any project is open. */
import { useEffect, useState } from 'react';
import { useEditor } from '../state/editor';
import { useSettings } from '../state/settings';
import { newProject, openProject } from '../services/session';
import { keysFor } from '../services/commands';
import { Button, Kbd } from '../ui/controls';
import { ProjectList, useRecentProjects, useSyncedProjects } from './ProjectList';
import logo from '../assets/logo.svg';

export function Home() {
  const [name, setName] = useState('');
  const [version, setVersion] = useState('');
  const [recent, removeRecent] = useRecentProjects();
  const sync = useSettings((s) => s.syncFolder);
  const synced = useSyncedProjects();
  useEffect(() => {
    void window.veyra.app.info().then((i) => setVersion(i.version));
  }, []);
  const create = () => void newProject(name.trim() || undefined);
  const openKey = keysFor('file.open')[0];
  return (
    <div className="home">
      <section className="home-start" aria-label="Start">
        <div className="home-brand">
          <img src={logo} alt="" width={28} height={28} />
          <span className="home-name">Veyra</span>
          {version && <span className="muted tnum">{version}</span>}
        </div>
        <label className="home-label" htmlFor="home-project-name">
          New project
        </label>
        <div className="home-row">
          <input
            id="home-project-name"
            className="field grow"
            value={name}
            placeholder="Untitled Project"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create();
            }}
          />
          <Button variant="primary" onClick={create}>
            Create
          </Button>
        </div>
        <label className="home-label">Open</label>
        <div className="home-row">
          <Button icon="folderOpen" className="grow" onClick={() => void openProject()}>
            Open project or package…
          </Button>
          {openKey && <Kbd k={openKey} />}
        </div>
        <p className="form-help">Projects are .veyra files you keep wherever you like. A .veyrapack is a project packed with its media, made with Share and transfer.</p>
        <span className="grow" />
        <Button variant="ghost" icon="settings" className="home-settings" onClick={() => useEditor.setState({ dialog: { kind: 'settings' } })}>
          Settings
        </Button>
      </section>
      <section className="home-lists" aria-label="Projects">
        <h2>Recent projects</h2>
        {recent == null ? <p className="muted">Loading…</p> : recent.length === 0 ? <p className="muted">Projects you open or save appear here.</p> : <ProjectList className="home-list" rows={recent} onRemove={(p) => void removeRecent(p)} />}
        {sync && (
          <>
            <h2>In your synced folder</h2>
            {synced == null ? <p className="muted">Reading {sync}…</p> : synced.length === 0 ? <p className="muted">No projects in {sync} yet.</p> : <ProjectList className="home-list" rows={synced} />}
          </>
        )}
      </section>
    </div>
  );
}

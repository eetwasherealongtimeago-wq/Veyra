/** Recent and synced project lists, shared by the start screen and the Open project dialog. */
import { useEffect, useState } from 'react';
import { useEditor } from '../state/editor';
import { useSettings } from '../state/settings';
import { openProject } from '../services/session';
import { dirName } from '../services/media';
import { Button, contextMenu, cx } from '../ui/controls';
import { Icon } from '../ui/Icon';

export interface ProjectRow {
  path: string;
  name: string;
  when: number;
  device?: string;
  missing?: boolean;
}

export function ago(ms: number) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleString();
}

/** Projects opened or saved on this computer, newest first. null while loading. */
export function useRecentProjects(): [ProjectRow[] | null, (path: string) => Promise<void>] {
  const [recent, setRecent] = useState<ProjectRow[] | null>(null);
  useEffect(() => {
    void window.veyra.project.recent().then((r) => setRecent(r.map((x) => ({ path: x.path, name: x.name, when: x.openedAt, missing: !x.exists }))));
  }, []);
  const remove = async (path: string) => {
    await window.veyra.project.removeRecent(path);
    setRecent((x) => x?.filter((y) => y.path !== path) ?? null);
  };
  return [recent, remove];
}

/** .veyra files in the sync folder (two levels deep). null while reading or when no folder is set. */
export function useSyncedProjects(): ProjectRow[] | null {
  const sync = useSettings((s) => s.syncFolder);
  const [synced, setSynced] = useState<ProjectRow[] | null>(null);
  useEffect(() => {
    if (!sync) return setSynced(null);
    let alive = true;
    setSynced(null);
    void (async () => {
      const rows: ProjectRow[] = [];
      const visit = async (dir: string, depth: number) => {
        const list = await window.veyra.fs.list(dir).catch(() => []);
        for (const e of list) {
          if (e.isDirectory && depth < 2) await visit(e.path, depth + 1);
          else if (!e.isDirectory && e.name.toLowerCase().endsWith('.veyra')) {
            const h = await window.veyra.project.peek(e.path).catch(() => null);
            rows.push({ path: e.path, name: h?.name ?? e.name.replace(/\.veyra$/i, ''), when: h?.savedAt ?? e.mtimeMs, device: h?.device });
          }
        }
      };
      await visit(sync, 0);
      if (alive) setSynced(rows.sort((a, b) => b.when - a.when));
    })();
    return () => {
      alive = false;
    };
  }, [sync]);
  return synced;
}

export function ProjectList({ rows, onOpen, onRemove, className }: { rows: ProjectRow[]; onOpen?: () => void; onRemove?: (path: string) => void; className?: string }) {
  const current = useEditor((s) => s.projectPath);
  const open = (p: string) => {
    onOpen?.();
    void openProject(p);
  };
  return (
    <div className={cx('dlg-list', className)}>
      {rows.map((r) => (
        <div
          key={r.path}
          className={cx('dlg-list-row', !r.missing && 'selectable', r.path === current && 'on')}
          onClick={() => !r.missing && open(r.path)}
          onContextMenu={(e) =>
            contextMenu(e, [
              { label: 'Open', disabled: r.missing, run: () => open(r.path) },
              { label: 'Show in folder', disabled: r.missing, run: () => void window.veyra.app.showItemInFolder(r.path) },
              ...(onRemove ? [{ separator: true }, { label: 'Remove from list', run: () => onRemove(r.path) }] : []),
            ])
          }
          title={r.path}
        >
          <Icon name="film" size={14} />
          <span className="grow proj-row">
            <span className={cx(r.missing && 'muted')}>{r.name}</span>
            <span className="dlg-path">
              <bdi>{dirName(r.path)}</bdi>
            </span>
          </span>
          <span className="muted tnum">{r.missing ? 'Not found' : `${r.device ? `${r.device}, ` : ''}${ago(r.when)}`}</span>
          {onRemove && r.missing && (
            <Button
              small
              variant="ghost"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(r.path);
              }}
            >
              Remove
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

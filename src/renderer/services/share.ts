/** Portable project packages (.veyrapack) and other ways to move a project between devices. */
import { serializeProject } from '@core/serialize';
import { store } from '../state/project';
import { editor, toast, upsertJob, removeJob } from '../state/editor';
import { baseName, dirName } from './media';
import { openProject } from './session';

export async function exportPackage(includeMedia: boolean): Promise<string | null> {
  const p = store.state;
  const output = await window.veyra.dialog.saveFile({ title: 'Export project package', defaultPath: `${p.name}.veyrapack`, filters: [{ name: 'Veyra package', extensions: ['veyrapack'] }] });
  if (!output) return null;
  const job = `pack-${Date.now()}`;
  upsertJob({ id: job, label: `Packaging ${p.name}`, progress: -1 });
  try {
    const media = Object.values(p.media).map((m) => ({ id: m.id, path: m.path }));
    const out = await window.veyra.share.pack({ projectJson: serializeProject(p), projectName: p.name, output: output.endsWith('.veyrapack') ? output : `${output}.veyrapack`, media, includeMedia });
    toast(`Package saved: ${baseName(out)}`, 'ok', { label: 'Show', run: () => void window.veyra.app.showItemInFolder(out) });
    return out;
  } catch (e) {
    toast(`Packaging failed: ${(e as Error).message}`, 'error');
    return null;
  } finally {
    removeJob(job);
  }
}

export async function importPackage(packagePath: string) {
  const dest = await window.veyra.dialog.openFiles({ title: 'Choose a folder to unpack the project into', directory: true, defaultPath: dirName(editor().projectPath ?? packagePath) });
  if (!dest[0]) return;
  const job = `unpack-${Date.now()}`;
  upsertJob({ id: job, label: `Unpacking ${baseName(packagePath)}`, progress: -1 });
  try {
    const { projectPath } = await window.veyra.share.unpack({ packagePath, destination: dest[0] });
    removeJob(job);
    await openProject(projectPath);
  } catch (e) {
    removeJob(job);
    toast(`Couldn't unpack: ${(e as Error).message}`, 'error');
  }
}

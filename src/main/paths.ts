import { app } from 'electron';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

/** Central place for every on-disk location Veyra uses. */
export const paths = {
  get userData() {
    return app.getPath('userData');
  },
  get settingsFile() {
    return join(app.getPath('userData'), 'settings.json');
  },
  get recentFile() {
    return join(app.getPath('userData'), 'recent.json');
  },
  /** Per-project version history (snapshots) */
  get history() {
    return ensure(join(app.getPath('userData'), 'history'));
  },
  /** Crash-recovery journals */
  get journals() {
    return ensure(join(app.getPath('userData'), 'journals'));
  },
  get updates() {
    return ensure(join(app.getPath('userData'), 'updates'));
  },
  get logs() {
    return ensure(join(app.getPath('userData'), 'logs'));
  },
  get accounts() {
    return ensure(join(app.getPath('userData'), 'accounts'));
  },
  /** Regenerable caches (thumbnails, waveforms, proxies). Safe to delete. */
  cache(kind: string) {
    return ensure(join(app.getPath('userData'), 'Cache', kind));
  },
};

export function ensure(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

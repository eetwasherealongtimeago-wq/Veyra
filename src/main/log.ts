import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths';

let file: string | null = null;

export function log(level: 'info' | 'warn' | 'error', ...parts: unknown[]): void {
  const line = `${new Date().toISOString()} [${level}] ${parts
    .map((p) => (p instanceof Error ? `${p.message}\n${p.stack}` : typeof p === 'string' ? p : JSON.stringify(p)))
    .join(' ')}\n`;
  if (level === 'error') process.stderr.write(line);
  else if (process.env.VEYRA_VERBOSE) process.stdout.write(line);
  try {
    file ??= join(paths.logs, `veyra-${new Date().toISOString().slice(0, 10)}.log`);
    appendFileSync(file, line);
  } catch {
    /* logging must never throw */
  }
}

/** Streaming .tgz reading for the AI engine download (main process, no dependencies). */
import { createReadStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { createGunzip } from 'node:zlib';

const str = (b: Buffer) => b.toString('utf8').replace(/\0.*$/s, '');
const octal = (b: Buffer) => parseInt(b.toString('ascii').replace(/\0.*$/, '').trim() || '0', 8);

/** Copy one file out of a gzipped tar to dest, reading only as far as that file. */
export async function extractFromTgz(tgz: string, entry: string, dest: string): Promise<void> {
  const gunzip = createReadStream(tgz).pipe(createGunzip());
  let buf: Buffer = Buffer.alloc(0);
  let skip = 0;
  let want = -1;
  let out: fsp.FileHandle | null = null;
  try {
    for await (const chunk of gunzip) {
      buf = buf.length ? Buffer.concat([buf, chunk as Buffer]) : (chunk as Buffer);
      for (;;) {
        if (out) {
          const n = Math.min(want, buf.length);
          await out.write(buf.subarray(0, n));
          want -= n;
          buf = buf.subarray(n);
          if (want === 0) {
            await out.close();
            out = null;
            return;
          }
          break;
        }
        if (skip > 0) {
          const n = Math.min(skip, buf.length);
          skip -= n;
          buf = buf.subarray(n);
          if (skip > 0) break;
          continue;
        }
        if (buf.length < 512) break;
        const h = buf.subarray(0, 512);
        buf = buf.subarray(512);
        if (h.every((x) => x === 0)) continue;
        const prefix = str(h.subarray(345, 500));
        const name = (prefix ? `${prefix}/` : '') + str(h.subarray(0, 100));
        const len = octal(h.subarray(124, 136));
        if (name === entry && h[156] !== 53 /* not a directory */) {
          out = await fsp.open(dest, 'w');
          want = len;
          if (len === 0) {
            await out.close();
            out = null;
            return;
          }
        } else skip = Math.ceil(len / 512) * 512;
      }
    }
  } finally {
    if (out) await out.close();
    gunzip.destroy();
  }
  throw new Error(`${entry} is missing from the package`);
}

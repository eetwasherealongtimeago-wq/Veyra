import { protocol, net } from 'electron';
import { createReadStream, promises as fsp } from 'node:fs';
import { compositeRange } from './photofile';
import { extname, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';

export const MEDIA_SCHEME = 'veyra-media';
export const APP_SCHEME = 'veyra-app';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
};

/** Must run before app 'ready'. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true },
    },
    {
      scheme: MEDIA_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true },
    },
  ]);
}

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

/** Encodes an absolute file path into a media URL that supports HTTP range requests. */
export function mediaUrlFor(path: string): string {
  return `${MEDIA_SCHEME}://file/${encodeURIComponent(path)}`;
}

export function decodeMediaUrl(url: string): string {
  const u = new URL(url);
  return decodeURIComponent(u.pathname.replace(/^\//, ''));
}

export function handleProtocols(rendererDir: string): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      const filePath = decodeMediaUrl(request.url);
      const stat = await fsp.stat(filePath);
      // A photo document is served as its flattened picture, read in place from the file.
      const photo = extname(filePath).toLowerCase() === '.veyraphoto' ? await compositeRange(filePath) : null;
      const base = photo?.offset ?? 0;
      const size = photo?.size ?? stat.size;
      const type = photo ? 'image/png' : (MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream');
      const range = request.headers.get('range');
      const baseHeaders: Record<string, string> = {
        'Accept-Ranges': 'bytes',
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      };
      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { ...baseHeaders, 'Content-Length': String(size) } });
      }
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? Number(m[1]) : 0;
        let end = m && m[2] ? Number(m[2]) : size - 1;
        if (m && !m[1] && m[2]) {
          // suffix range: last N bytes
          start = Math.max(0, size - Number(m[2]));
          end = size - 1;
        }
        end = Math.min(end, size - 1);
        if (start > end || start >= size) {
          return new Response(null, { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` } });
        }
        const stream = createReadStream(filePath, { start: base + start, end: base + end, highWaterMark: 1 << 20 });
        return new Response(Readable.toWeb(stream) as ReadableStream, {
          status: 206,
          headers: { ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
        });
      }
      const stream = createReadStream(filePath, photo ? { start: base, end: base + size - 1, highWaterMark: 1 << 20 } : { highWaterMark: 1 << 20 });
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(size) },
      });
    } catch (err) {
      return new Response(String(err), { status: 404 });
    }
  });

  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const full = normalize(join(rendererDir, rel));
    if (!full.startsWith(normalize(rendererDir + sep)) && full !== normalize(rendererDir)) {
      return new Response('Forbidden', { status: 403 });
    }
    const res = await net.fetch(pathToFileURL(full).toString());
    const headers = new Headers(res.headers);
    const type = MIME[extname(full).toLowerCase()];
    if (type) headers.set('Content-Type', type);
    for (const [k, v] of Object.entries(isolationHeaders)) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  });
}

export { isolationHeaders };

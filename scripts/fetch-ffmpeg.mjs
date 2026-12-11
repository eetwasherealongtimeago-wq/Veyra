#!/usr/bin/env node
/**
 * Downloads the FFmpeg + ffprobe binaries Veyra ships, into vendor/ffmpeg/<os>-<arch>/.
 *
 *   node scripts/fetch-ffmpeg.mjs                 # this machine's platform
 *   node scripts/fetch-ffmpeg.mjs mac-arm64       # a specific target
 *
 * Sources (GPL builds, compatible with Veyra's GPL-3.0 licence; no non-free parts):
 *   Windows: BtbN/FFmpeg-Builds   macOS: jellyfin/jellyfin-ffmpeg portable builds
 * scripts/ffmpeg-sources.json says which release and asset to use. When it has a sha256
 * for a target the download must match it; otherwise the computed hash is printed so it
 * can be pinned. Every build is checked for the encoders Veyra's export presets need,
 * and its origin is written to SOURCE.txt next to the binaries.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sources = JSON.parse(readFileSync(join(root, 'scripts', 'ffmpeg-sources.json'), 'utf8'));
const REQUIRED = ['libx264', 'prores_ks', 'dnxhd', 'ffv1', 'aac', 'pcm_s24le', 'libvpx-vp9', 'libopus', 'flac'];

const osName = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform];
const target = process.argv[2] ?? `${osName}-${process.arch}`;
const src = sources.targets[target];
if (!src) {
  console.error(`No FFmpeg source configured for ${target}. Known: ${Object.keys(sources.targets).join(', ')}`);
  process.exit(1);
}
const exe = target.startsWith('win') ? '.exe' : '';
const out = join(root, 'vendor', 'ffmpeg', target);

if (existsSync(join(out, `ffmpeg${exe}`)) && existsSync(join(out, `ffprobe${exe}`)) && !process.argv.includes('--force')) {
  console.log(`FFmpeg for ${target} is already in ${out} (use --force to fetch again)`);
  process.exit(0);
}

const headers = { 'user-agent': 'veyra-build', accept: 'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function json(url) {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
  return r.json();
}

const re = new RegExp(src.asset);
const isSums = (a, name) => a.name === `${name}.sha256` || a.name === `${name}.sha256sum` || /^(checksums\.sha256|sha256sums(\.txt)?)$/i.test(a.name);
let rel;
let asset;
if (src.tag === 'latest') {
  // A rolling builder publishes a new release every day and uploads its files over a while
  // after creating it, so the newest release can still be missing the archive or its
  // checksum. Use the newest release that has both.
  const recent = await json(`https://api.github.com/repos/${src.repo}/releases?per_page=10`);
  for (const r of recent) {
    if (r.draft) continue;
    const a = r.assets.find((x) => re.test(x.name) && (x.state ?? 'uploaded') === 'uploaded');
    if (a && r.assets.some((x) => isSums(x, a.name))) {
      rel = r;
      asset = a;
      break;
    }
    console.log(`${src.repo} ${r.tag_name} has no complete ${target} build yet; trying an earlier release`);
  }
  if (!asset) throw new Error(`None of the 10 newest ${src.repo} releases has an asset matching /${src.asset}/ with its checksum`);
} else {
  rel = await json(`https://api.github.com/repos/${src.repo}/releases/tags/${src.tag}`);
  asset = rel.assets.find((a) => re.test(a.name));
  if (!asset) throw new Error(`No asset matching /${src.asset}/ in ${src.repo} ${rel.tag_name}`);
}
console.log(`Downloading ${asset.name} from ${src.repo} ${rel.tag_name} (${(asset.size / 1048576).toFixed(0)} MB)`);

const work = join(tmpdir(), `veyra-ffmpeg-${process.pid}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const archive = join(work, asset.name);
const res = await fetch(asset.browser_download_url, { headers: { 'user-agent': 'veyra-build' } });
if (!res.ok) throw new Error(`Download failed: ${res.status}`);
await pipeline(Readable.fromWeb(res.body), createWriteStream(archive));

const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (src.sha256 && src.sha256 !== sha) throw new Error(`Checksum mismatch for ${asset.name}: expected ${src.sha256}, got ${sha}`);
if (!src.sha256) {
  // Rolling releases (BtbN's "latest" is rebuilt daily) can't be pinned; check the
  // download against the checksum file the builder publishes with the release instead.
  const sums = rel.assets.find((a) => isSums(a, asset.name));
  if (!sums) throw new Error(`${src.repo} ${rel.tag_name} publishes no checksum for ${asset.name}; pin "sha256" in scripts/ffmpeg-sources.json`);
  const text = await (await fetch(sums.browser_download_url, { headers: { 'user-agent': 'veyra-build' } })).text();
  const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(asset.name) || /^[0-9a-f]{64}\s*$/i.test(l.trim()));
  const published = line?.trim().slice(0, 64).toLowerCase();
  if (!published || !/^[0-9a-f]{64}$/.test(published)) throw new Error(`No checksum for ${asset.name} in ${sums.name}`);
  if (published !== sha) throw new Error(`Checksum mismatch for ${asset.name}: ${sums.name} says ${published}, got ${sha}`);
  console.log(`Matches the checksum in ${sums.name} published with ${src.repo} ${rel.tag_name}`);
  if (src.tag !== 'latest') console.log(`::notice::${target} FFmpeg is not pinned. To pin it, set "sha256": "${sha}" in scripts/ffmpeg-sources.json`);
}

// Unpack (bsdtar on macOS/Windows reads zip and xz; on Linux use unzip for zip).
const x = join(work, 'x');
mkdirSync(x);
if (archive.endsWith('.zip') && process.platform === 'linux') execFileSync('unzip', ['-q', archive, '-d', x]);
else execFileSync('tar', ['-xf', archive, '-C', x]);

function find(dir, name) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      const f = find(p, name);
      if (f) return f;
    } else if (e === name) return p;
  }
  return null;
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of ['ffmpeg', 'ffprobe']) {
  const f = find(x, name + exe);
  if (!f) throw new Error(`${name}${exe} not found in ${asset.name}`);
  copyFileSync(f, join(out, name + exe));
  if (!exe) chmodSync(join(out, name), 0o755);
}

// Check the build has what the export presets use (only when it can run here).
const runnable = target === `${osName}-${process.arch}`;
let version = 'unknown';
if (runnable) {
  if (process.platform === 'darwin') {
    // Remove quarantine if any, and sign ad hoc so the binaries run on Apple Silicon.
    for (const n of ['ffmpeg', 'ffprobe']) execFileSync('codesign', ['--force', '--sign', '-', join(out, n)]);
  }
  version = /ffmpeg version (\S+)/.exec(execFileSync(join(out, `ffmpeg${exe}`), ['-hide_banner', '-version']).toString())?.[1] ?? 'unknown';
  const encoders = execFileSync(join(out, `ffmpeg${exe}`), ['-hide_banner', '-encoders'], { maxBuffer: 8 << 20 }).toString();
  const missing = REQUIRED.filter((e) => !new RegExp(`^\\s[VAS][\\w.]{5}\\s+${e.replace(/[-]/g, '\\-')}\\s`, 'm').test(encoders));
  if (missing.length) throw new Error(`This FFmpeg build lacks encoders Veyra needs: ${missing.join(', ')}`);
  execFileSync(join(out, `ffprobe${exe}`), ['-hide_banner', '-version']);
  console.log(`FFmpeg ${version} has every required encoder`);
}

writeFileSync(
  join(out, 'SOURCE.txt'),
  `FFmpeg ${version} for ${target}\nBuilt by: https://github.com/${src.repo} (release ${rel.tag_name})\nArchive: ${asset.browser_download_url}\nSHA-256: ${sha}\nLicence: GPL (see LICENSE-ffmpeg.txt)\n`,
);
const notice = join(root, 'vendor', 'ffmpeg', 'LICENSE-ffmpeg.txt');
writeFileSync(
  notice,
  `Veyra includes the FFmpeg and ffprobe programs (https://ffmpeg.org), unmodified,\nas separate executables that Veyra runs. These builds are licensed under the GNU\nGeneral Public License, version 3 or later (they include GPL libraries such as x264).\n\nThe exact source code for each build is available from its builder:\n  Windows: https://github.com/BtbN/FFmpeg-Builds (each release names the FFmpeg commit)\n  macOS:   https://github.com/jellyfin/jellyfin-ffmpeg (source tag matching the release)\n\nThe full licence text: https://www.gnu.org/licenses/gpl-3.0.txt\nFFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.\n`,
);
rmSync(work, { recursive: true, force: true });
console.log(`FFmpeg for ${target} is in ${out}`);

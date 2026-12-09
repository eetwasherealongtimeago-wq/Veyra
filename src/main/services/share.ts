/**
 * Moving projects between devices without a Veyra server:
 *  - portable packages (.veyrapack): a tar archive with a sha256 manifest
 *  - nearby devices: UDP discovery + HTTP transfer on the local network; every
 *    incoming transfer must be accepted by the person on the receiving computer
 *  - GitHub: a private repository in the user's own account
 */
import { app, BrowserWindow, ipcMain, net, safeStorage } from 'electron';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { pack, unpack, inspectPackage, safeName, uniquePath, sha256File, type PackOptions } from './package';
import { createReadStream, promises as fsp } from 'node:fs';
import { basename, join } from 'node:path';
import { hostname, networkInterfaces } from 'node:os';
import dgram from 'node:dgram';
import http from 'node:http';
import type { DeviceCodeInfo, GitHubAccount, LanEvent, LanOffer, LanPeer, JobProgress } from '../../shared/ipc';
import { paths, ensure } from '../paths';
import { writeFileAtomic } from '../atomic';
import { getSettings } from './settings';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function send(channel: string, payload: unknown) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
}
const jobProgress = (p: JobProgress) => send('media:jobProgress', p);

// ─── Nearby devices (LAN) ────────────────────────────────────────────────────

const DISCOVERY_PORT = Number(process.env.VEYRA_LAN_PORT) || 47815;
const BEACON_MS = 2000;
const PEER_TTL_MS = 8000;
const OFFER_TIMEOUT_MS = 120_000;
const MAX_PACKAGE_BYTES = 512 * 1024 ** 3;

interface Pending {
  offer: LanOffer;
  host: string;
  state: 'waiting' | 'accepted' | 'uploading' | 'done' | 'closed';
  token?: string;
  decide?: (accepted: boolean) => void;
  finished?: { resolve: (p: string) => void; reject: (e: Error) => void };
  timer?: NodeJS.Timeout;
}

interface Lan {
  id: string;
  name: string;
  port: number;
  udp: dgram.Socket;
  server: http.Server;
  beacon?: NodeJS.Timeout;
  announce: (bye?: boolean) => void;
  peers: Map<string, LanPeer & { seen: number }>;
  offers: Map<string, Pending>;
}

let lan: Lan | null = null;

function lanEvent(e: LanEvent) {
  send('share:lanEvent', e);
}

function peerList(): LanPeer[] {
  return lan ? [...lan.peers.values()].map(({ seen: _s, ...p }) => p).sort((a, b) => a.name.localeCompare(b.name)) : [];
}

function broadcastTargets(): string[] {
  const out = new Set<string>(['255.255.255.255']);
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const a = i.address.split('.').map(Number);
      const m = i.netmask.split('.').map(Number);
      out.add(a.map((x, k) => (x | (~m[k] & 255)) >>> 0).join('.'));
    }
  }
  for (const t of (process.env.VEYRA_LAN_TARGETS ?? '').split(',').filter(Boolean)) out.add(t);
  return [...out];
}

function transfersDir() {
  return ensure(join(app.getPath('downloads'), 'Veyra transfers'));
}

function readJson(req: http.IncomingMessage, limit = 8192): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function reply(res: http.ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function closeOffer(p: Pending, reason: string) {
  if (!lan || p.state === 'closed' || p.state === 'done') return;
  p.state = 'closed';
  if (p.timer) clearTimeout(p.timer);
  p.decide?.(false);
  p.finished?.reject(new Error(reason));
  lan.offers.delete(p.offer.offerId);
  lanEvent({ type: 'offerClosed', offerId: p.offer.offerId, reason });
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  const l = lan;
  if (!l) return reply(res, 503, { error: 'stopped' });
  const url = new URL(req.url ?? '/', 'http://x');
  const host = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');

  if (req.method === 'POST' && url.pathname === '/v1/offer') {
    if ([...l.offers.values()].filter((p) => p.state === 'waiting').length >= 4) return reply(res, 429, { error: 'busy' });
    let body: { from?: unknown; fileName?: unknown; bytes?: unknown };
    try {
      body = (await readJson(req)) as typeof body;
    } catch {
      return reply(res, 400, { error: 'bad request' });
    }
    const bytes = Number(body.bytes);
    const fileName = safeName(basename(String(body.fileName ?? '')), 'Project.veyrapack');
    if (!fileName.toLowerCase().endsWith('.veyrapack') || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_PACKAGE_BYTES) return reply(res, 400, { error: 'Only Veyra packages can be sent' });
    const offer: LanOffer = { offerId: randomUUID(), from: String(body.from ?? host).slice(0, 64), fileName, bytes };
    const p: Pending = { offer, host, state: 'waiting' };
    l.offers.set(offer.offerId, p);
    const accepted = await new Promise<boolean>((resolve) => {
      p.decide = resolve;
      p.timer = setTimeout(() => closeOffer(p, 'Nobody answered on the other computer'), OFFER_TIMEOUT_MS);
      res.on('close', () => {
        if (p.state === 'waiting') closeOffer(p, 'The sender cancelled');
      });
      lanEvent({ type: 'offer', offer });
    });
    p.decide = undefined;
    if (p.timer) clearTimeout(p.timer);
    if (!accepted || p.state !== 'accepted') return reply(res, 403, { error: 'declined' });
    p.token = randomBytes(24).toString('hex');
    p.timer = setTimeout(() => closeOffer(p, 'The transfer did not start'), 60_000);
    return reply(res, 200, { offerId: offer.offerId, token: p.token });
  }

  const m = /^\/v1\/upload\/([\w-]+)$/.exec(url.pathname);
  if (req.method === 'PUT' && m) {
    const p = l.offers.get(m[1]);
    const token = String(req.headers['x-veyra-token'] ?? '');
    const sha = String(req.headers['x-veyra-sha256'] ?? '').toLowerCase();
    const okToken = p?.token && token.length === p.token.length && timingSafeEqual(Buffer.from(token), Buffer.from(p.token));
    if (!p || p.state !== 'accepted' || !okToken || p.host !== host) return reply(res, 403, { error: 'not allowed' });
    if (Number(req.headers['content-length']) !== p.offer.bytes || !/^[0-9a-f]{64}$/.test(sha)) return reply(res, 400, { error: 'bad upload' });
    p.state = 'uploading';
    if (p.timer) clearTimeout(p.timer);
    const dir = transfersDir();
    const partial = join(dir, `.${p.offer.offerId}.partial`);
    const out = await fsp.open(partial, 'w');
    const h = createHash('sha256');
    let n = 0;
    let last = 0;
    try {
      for await (const chunk of req) {
        const c = chunk as Buffer;
        n += c.length;
        if (n > p.offer.bytes) throw new Error('The sender sent more data than announced');
        h.update(c);
        await out.write(c);
        if (Date.now() - last > 200) {
          last = Date.now();
          lanEvent({ type: 'progress', offerId: p.offer.offerId, progress: n / p.offer.bytes });
        }
      }
      await out.close();
      if (n !== p.offer.bytes) throw new Error('The transfer was interrupted');
      if (h.digest('hex') !== sha) throw new Error('The received file is damaged (checksum mismatch)');
      const stem = p.offer.fileName.replace(/\.veyrapack$/i, '');
      const dest = await uniquePath(dir, stem, '.veyrapack');
      await fsp.rename(partial, dest);
      p.state = 'done';
      p.offer.receivedPath = dest;
      l.offers.delete(p.offer.offerId);
      lanEvent({ type: 'progress', offerId: p.offer.offerId, progress: 1 });
      lanEvent({ type: 'received', offer: p.offer });
      p.finished?.resolve(dest);
      return reply(res, 200, { ok: true });
    } catch (e) {
      await out.close().catch(() => {});
      await fsp.rm(partial, { force: true });
      const msg = (e as Error).message || 'The transfer failed';
      p.state = 'accepted'; // let closeOffer report it
      closeOffer(p, msg);
      return reply(res, 400, { error: msg });
    }
  }
  if (req.method === 'GET' && url.pathname === '/v1/hello') return reply(res, 200, { id: l.id, name: l.name, app: 'veyra' });
  reply(res, 404, { error: 'not found' });
}

export async function lanStart(name: string): Promise<{ port: number; id: string }> {
  if (lan) {
    lan.name = name || hostname();
    return { port: lan.port, id: lan.id };
  }
  const id = randomUUID();
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => reply(res, 500, { error: 'internal error' }));
  });
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise<void>((resolve, reject) => {
    udp.once('error', reject);
    udp.bind(DISCOVERY_PORT, () => {
      udp.setBroadcast(true);
      resolve();
    });
  }).catch((e) => {
    server.close();
    throw new Error(`Couldn't open the local network port (${(e as Error).message})`);
  });
  const platform = process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux';
  const l: Lan = {
    id,
    name: name || hostname(),
    port,
    udp,
    server,
    peers: new Map(),
    offers: new Map(),
    announce: (bye = false) => {
      const msg = Buffer.from(JSON.stringify({ app: 'veyra', v: 1, id, name: l.name, port, platform, version: app.getVersion(), bye }));
      for (const t of broadcastTargets()) udp.send(msg, DISCOVERY_PORT, t, () => {});
    },
  };
  lan = l;
  udp.on('message', (msg, rinfo) => {
    let b: { app?: string; v?: number; id?: string; name?: string; port?: number; platform?: string; version?: string; bye?: boolean };
    try {
      b = JSON.parse(msg.toString('utf8'));
    } catch {
      return;
    }
    if (b.app !== 'veyra' || b.v !== 1 || !b.id || b.id === l.id || typeof b.port !== 'number') return;
    const prev = l.peers.get(b.id);
    if (b.bye) {
      if (prev) {
        l.peers.delete(b.id);
        lanEvent({ type: 'peers', peers: peerList() });
      }
      return;
    }
    const peer = { id: b.id, name: String(b.name ?? rinfo.address).slice(0, 64), host: rinfo.address, port: b.port, platform: String(b.platform ?? ''), version: String(b.version ?? ''), seen: Date.now() };
    l.peers.set(b.id, peer);
    if (!prev || prev.name !== peer.name || prev.host !== peer.host) lanEvent({ type: 'peers', peers: peerList() });
  });
  udp.on('error', () => {});
  l.beacon = setInterval(() => {
    l.announce();
    const now = Date.now();
    let changed = false;
    for (const [k, p] of l.peers)
      if (now - p.seen > PEER_TTL_MS) {
        l.peers.delete(k);
        changed = true;
      }
    if (changed) lanEvent({ type: 'peers', peers: peerList() });
  }, BEACON_MS);
  l.announce();
  return { port, id };
}

export async function lanStop(): Promise<void> {
  const l = lan;
  if (!l) return;
  l.announce(true);
  clearInterval(l.beacon);
  for (const p of l.offers.values()) closeOffer(p, 'Local network sharing was turned off');
  lan = null;
  await new Promise((r) => setTimeout(r, 50));
  l.udp.close();
  l.server.closeAllConnections?.();
  await new Promise<void>((r) => l.server.close(() => r()));
  lanEvent({ type: 'peers', peers: [] });
}

function request(opts: http.RequestOptions, body?: Buffer | NodeJS.ReadableStream, onWritten?: (n: number) => void): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        let json: Record<string, unknown> = {};
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          /* empty */
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('The other computer stopped responding')));
    if (!body) return req.end();
    if (Buffer.isBuffer(body)) return req.end(body);
    let n = 0;
    body.on('data', (c: Buffer) => {
      n += c.length;
      onWritten?.(n);
      if (!req.write(c)) {
        body.pause();
        req.once('drain', () => body.resume());
      }
    });
    body.on('end', () => req.end());
    body.on('error', (e) => req.destroy(e));
  });
}

export async function lanSend(peerId: string, filePath: string): Promise<void> {
  const l = lan;
  if (!l) throw new Error('Local network sharing is off');
  const peer = l.peers.get(peerId);
  if (!peer) throw new Error('That computer is no longer available');
  const st = await fsp.stat(filePath);
  const sha = await sha256File(filePath);
  const offer = Buffer.from(JSON.stringify({ from: l.name, fileName: basename(filePath), bytes: st.size }));
  const r = await request({ host: peer.host, port: peer.port, method: 'POST', path: '/v1/offer', headers: { 'content-type': 'application/json', 'content-length': offer.length }, timeout: OFFER_TIMEOUT_MS + 10_000 }, offer);
  if (r.status === 403) throw new Error('Declined');
  if (r.status === 429) throw new Error(`${peer.name} has other transfers waiting; try again shortly`);
  if (r.status !== 200) throw new Error(String(r.json.error ?? `The other computer answered ${r.status}`));
  const offerId = String(r.json.offerId);
  let last = 0;
  const up = await request(
    { host: peer.host, port: peer.port, method: 'PUT', path: `/v1/upload/${offerId}`, headers: { 'content-length': st.size, 'x-veyra-token': String(r.json.token), 'x-veyra-sha256': sha }, timeout: 60_000 },
    createReadStream(filePath, { highWaterMark: 1 << 20 }),
    (n) => {
      if (Date.now() - last > 200) {
        last = Date.now();
        lanEvent({ type: 'progress', offerId, progress: n / st.size });
      }
    },
  );
  if (up.status !== 200) throw new Error(String(up.json.error ?? `Transfer failed (${up.status})`));
  lanEvent({ type: 'progress', offerId, progress: 1 });
}

/** Accept or decline an incoming offer. Accepting resolves with the received package's path once it has arrived and been verified. */
export async function lanAccept(offerId: string, accept: boolean): Promise<string | null> {
  const p = lan?.offers.get(offerId);
  if (!p || p.state !== 'waiting') throw new Error('That transfer is no longer available');
  if (!accept) {
    p.decide?.(false);
    closeOffer(p, 'Declined');
    return null;
  }
  p.state = 'accepted';
  const done = new Promise<string>((resolve, reject) => (p.finished = { resolve, reject }));
  p.decide?.(true);
  return done;
}

// ─── GitHub (private repository in the user's own account) ───────────────────

const GH_API = process.env.VEYRA_GITHUB_API || 'https://api.github.com';
const GH_WEB = process.env.VEYRA_GITHUB_WEB || 'https://github.com';
const REPO = 'veyra-projects';
declare const __VEYRA_GITHUB_CLIENT_ID__: string;

/** OAuth app client id for one-click sign-in: build-time constant, environment, or settings. */
function clientId(): string {
  let built = '';
  try {
    built = __VEYRA_GITHUB_CLIENT_ID__;
  } catch {
    /* not defined outside the bundled build (unit tests) */
  }
  return String(process.env.VEYRA_GITHUB_CLIENT_ID || getSettings().githubClientId || built || '').trim();
}

interface Stored {
  v: 1;
  enc: boolean;
  token: string;
  account: GitHubAccount;
}

const tokenFile = () => join(paths.accounts, 'github.json');
let cachedToken: string | null | undefined;

async function loadToken(): Promise<{ token: string; account: GitHubAccount } | null> {
  try {
    const s = JSON.parse(await fsp.readFile(tokenFile(), 'utf8')) as Stored;
    const token = s.enc ? safeStorage.decryptString(Buffer.from(s.token, 'base64')) : s.token;
    cachedToken = token;
    return { token, account: s.account };
  } catch {
    cachedToken = null;
    return null;
  }
}

async function saveToken(token: string, account: GitHubAccount) {
  const enc = safeStorage.isEncryptionAvailable();
  const s: Stored = { v: 1, enc, token: enc ? safeStorage.encryptString(token).toString('base64') : token, account };
  await writeFileAtomic(tokenFile(), JSON.stringify(s));
  await fsp.chmod(tokenFile(), 0o600).catch(() => {});
  cachedToken = token;
}

class GitHubError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function gh<T>(path: string, init: { method?: string; body?: unknown; token?: string; raw?: boolean } = {}): Promise<T> {
  const token = init.token ?? cachedToken ?? (await loadToken())?.token;
  if (!token) throw new GitHubError('Not signed in to GitHub', 401);
  const res = await net.fetch(`${GH_API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      accept: init.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': `Veyra/${app.getVersion()}`,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    let msg = `GitHub answered ${res.status}`;
    try {
      const j = (await res.json()) as { message?: string };
      if (j.message) msg = j.message;
    } catch {
      /* not json */
    }
    if (res.status === 401) msg = 'GitHub rejected the sign-in. Sign in again in Settings.';
    throw new GitHubError(msg, res.status);
  }
  if (init.raw) return (await res.text()) as T;
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

async function fetchAccount(token: string): Promise<GitHubAccount> {
  const u = await gh<{ login: string; name: string | null; avatar_url: string | null }>('/user', { token });
  return { login: u.login, name: u.name, avatarUrl: u.avatar_url };
}

export async function githubStatus(): Promise<GitHubAccount | null> {
  const s = await loadToken();
  if (!s) return null;
  try {
    const account = await fetchAccount(s.token);
    if (account.login !== s.account.login || account.avatarUrl !== s.account.avatarUrl) await saveToken(s.token, account);
    return account;
  } catch (e) {
    if (e instanceof GitHubError && e.status === 401) {
      await githubLogout();
      return null;
    }
    return s.account; // offline: keep the session
  }
}

let device: { code: string; interval: number; expires: number } | null = null;

async function postForm<T>(url: string, form: Record<string, string>): Promise<T> {
  const res = await net.fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': `Veyra/${app.getVersion()}` }, body: new URLSearchParams(form).toString() });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return (await res.json()) as T;
}

export async function githubBeginLogin(): Promise<DeviceCodeInfo> {
  const cid = clientId();
  if (!cid) throw new Error('One-click sign-in is not set up in this build. Use a personal access token instead.');
  const r = await postForm<{ device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number; error_description?: string }>(`${GH_WEB}/login/device/code`, { client_id: cid, scope: 'repo' });
  if (!r.device_code) throw new Error(r.error_description ?? 'GitHub did not start sign-in');
  device = { code: r.device_code, interval: Math.max(5, r.interval || 5), expires: Date.now() + r.expires_in * 1000 };
  return { userCode: r.user_code, verificationUri: r.verification_uri, expiresIn: r.expires_in, interval: device.interval };
}

export async function githubCompleteLogin(): Promise<GitHubAccount> {
  const d = device;
  if (!d) throw new Error('Sign-in was not started');
  let interval = d.interval;
  while (device === d && Date.now() < d.expires) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    if (device !== d) break;
    const r = await postForm<{ access_token?: string; error?: string; error_description?: string; interval?: number }>(`${GH_WEB}/login/oauth/access_token`, {
      client_id: clientId(),
      device_code: d.code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    if (r.access_token) {
      device = null;
      const account = await fetchAccount(r.access_token);
      await saveToken(r.access_token, account);
      return account;
    }
    if (r.error === 'authorization_pending') continue;
    if (r.error === 'slow_down') {
      interval = (r.interval ?? interval) + 5;
      continue;
    }
    device = null;
    if (r.error === 'access_denied') throw new Error('Sign-in was cancelled on GitHub');
    if (r.error === 'expired_token') throw new Error('The code expired. Start sign-in again.');
    throw new Error(r.error_description ?? r.error ?? 'Sign-in failed');
  }
  throw new Error(device === d ? 'The code expired. Start sign-in again.' : 'Sign-in was cancelled');
}

export async function githubTokenLogin(token: string): Promise<GitHubAccount> {
  const t = token.trim();
  if (!/^[\w-]{20,255}$/.test(t)) throw new Error('That does not look like a GitHub token');
  const account = await fetchAccount(t).catch((e) => {
    throw new Error(e instanceof GitHubError && e.status === 401 ? 'GitHub did not accept that token' : (e as Error).message);
  });
  await saveToken(t, account);
  return account;
}

export async function githubLogout(): Promise<void> {
  device = null;
  cachedToken = null;
  await fsp.rm(tokenFile(), { force: true });
}

async function account(): Promise<GitHubAccount> {
  const s = await loadToken();
  if (!s) throw new Error('Not signed in to GitHub');
  return s.account;
}

const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');

async function ensureRepo(login: string) {
  try {
    const r = await gh<{ private: boolean; default_branch: string }>(`/repos/${login}/${REPO}`);
    if (!r.private) throw new Error(`Your repository ${REPO} is public. Make it private on GitHub (Settings, Danger zone) before syncing projects.`);
    return;
  } catch (e) {
    if (!(e instanceof GitHubError) || e.status !== 404) throw e;
  }
  try {
    await gh(`/user/repos`, { method: 'POST', body: { name: REPO, private: true, auto_init: true, description: 'Projects synced by Veyra' } });
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) throw new Error(`Create a private repository named ${REPO} in your GitHub account, then try again. Your token is not allowed to create it.`);
    throw e;
  }
}

interface Index {
  version: 1;
  projects: { id: string; name: string; path: string; updatedAt: string; device: string }[];
}

async function getFile(login: string, path: string): Promise<{ sha: string; text: string } | null> {
  try {
    const r = await gh<{ sha: string; content?: string; encoding?: string }>(`/repos/${login}/${REPO}/contents/${enc(path)}`);
    const text = r.encoding === 'base64' && r.content ? Buffer.from(r.content, 'base64').toString('utf8') : await gh<string>(`/repos/${login}/${REPO}/contents/${enc(path)}`, { raw: true });
    return { sha: r.sha, text };
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

async function putFile(login: string, path: string, text: string, message: string, sha?: string) {
  return gh<{ content: { html_url: string; sha: string } }>(`/repos/${login}/${REPO}/contents/${enc(path)}`, {
    method: 'PUT',
    body: { message, content: Buffer.from(text, 'utf8').toString('base64'), ...(sha ? { sha } : {}) },
  });
}

export async function githubPush(o: { projectPath: string; projectName: string; json: string }): Promise<{ url: string }> {
  const { login } = await account();
  const parsed = JSON.parse(o.json) as { format?: string; project?: { id?: string } };
  const id = String(parsed.project?.id ?? '').replace(/[^\w-]/g, '');
  if (parsed.format !== 'veyra-project' || !id) throw new Error('Not a Veyra project');
  await ensureRepo(login);
  const path = `projects/${id}/project.veyra`;
  const device = String(getSettings().deviceName || hostname());
  const existing = await getFile(login, path);
  const put = await putFile(login, path, o.json, `Update ${o.projectName} from ${device}`, existing?.sha);
  for (let attempt = 0; ; attempt++) {
    const idx = await getFile(login, 'index.json');
    let index: Index = { version: 1, projects: [] };
    try {
      if (idx) index = JSON.parse(idx.text) as Index;
    } catch {
      /* rebuild */
    }
    index.projects = index.projects.filter((p) => p.id !== id);
    index.projects.push({ id, name: o.projectName, path, updatedAt: new Date().toISOString(), device });
    try {
      await putFile(login, 'index.json', JSON.stringify(index, null, 1), `Index ${o.projectName}`, idx?.sha);
      break;
    } catch (e) {
      if (!(e instanceof GitHubError) || (e.status !== 409 && e.status !== 422) || attempt >= 3) throw e;
    }
  }
  return { url: put.content.html_url };
}

export async function githubList(): Promise<{ name: string; path: string; updatedAt: string }[]> {
  const { login } = await account();
  const idx = await getFile(login, 'index.json').catch((e) => {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  });
  if (!idx) return [];
  const index = JSON.parse(idx.text) as Index;
  return index.projects.map((p) => ({ name: p.name, path: p.path, updatedAt: p.updatedAt })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function githubPull(o: { path: string; destination: string }): Promise<string> {
  const { login } = await account();
  if (!/^projects\/[\w-]+\/project\.veyra$/.test(o.path)) throw new Error('Unexpected project path');
  const text = await gh<string>(`/repos/${login}/${REPO}/contents/${enc(o.path)}`, { raw: true });
  const parsed = JSON.parse(text) as { format?: string; project?: { name?: string } };
  if (parsed.format !== 'veyra-project') throw new Error('The file on GitHub is not a Veyra project');
  const dest = await uniquePath(o.destination, safeName(parsed.project?.name ?? 'Project'), '.veyra');
  await writeFileAtomic(dest, text);
  return dest;
}

// ─── IPC ─────────────────────────────────────────────────────────────────────

export function registerShareIpc(): void {
  ipcMain.handle('share:pack', (_e, o: PackOptions) => pack(o, { appVersion: app.getVersion(), progress: jobProgress }));
  ipcMain.handle('share:unpack', (_e, o: { packagePath: string; destination: string; jobId?: string }) => unpack(o, { progress: jobProgress }));
  ipcMain.handle('share:inspect', (_e, p: string) => inspectPackage(p));
  ipcMain.handle('share:lanStart', (_e, name: string) => lanStart(name));
  ipcMain.handle('share:lanStop', () => lanStop());
  ipcMain.handle('share:lanPeers', () => peerList());
  ipcMain.handle('share:lanSend', (_e, id: string, p: string) => lanSend(id, p));
  ipcMain.handle('share:lanAccept', (_e, id: string, a: boolean) => lanAccept(id, a));
  ipcMain.handle('share:githubStatus', () => githubStatus());
  ipcMain.handle('share:githubOptions', () => ({ deviceFlow: !!clientId(), secureStorage: safeStorage.isEncryptionAvailable() }));
  ipcMain.handle('share:githubBeginLogin', () => githubBeginLogin());
  ipcMain.handle('share:githubCompleteLogin', () => githubCompleteLogin());
  ipcMain.handle('share:githubTokenLogin', (_e, t: string) => githubTokenLogin(t));
  ipcMain.handle('share:githubLogout', () => githubLogout());
  ipcMain.handle('share:githubPush', (_e, o: { projectPath: string; projectName: string; json: string }) => githubPush(o));
  ipcMain.handle('share:githubList', () => githubList());
  ipcMain.handle('share:githubPull', (_e, o: { path: string; destination: string }) => githubPull(o));
  app.on('before-quit', () => void lanStop());
}

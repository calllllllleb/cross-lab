// XuShuxi — serve the built app and persist history behind Tailscale HTTPS.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { BlockList } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';
import { createHistoryApi } from './dist-server/historyServer.mjs';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || '4173');
const dist = await realpath(path.resolve(process.env.DIST_DIR || 'dist'));
const historyFile = path.resolve(process.env.HISTORY_FILE || 'data/history.json');
const allowedHosts = new Set((process.env.ALLOWED_HOSTS || '').split(',').map(value => value.trim().toLowerCase()));
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const authorityPattern = /^(\[::1\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::([0-9]{1,5}))?$/i;
const handleHistory = createHistoryApi(historyFile, process.env.HISTORY_DB);
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
const compressible = new Set(['.html', '.js', '.mjs', '.css', '.wasm', '.json', '.map', '.svg', '.txt']);
let stopping = false;

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

function json(res, status, body) {
  send(res, status, JSON.stringify(body), mimeTypes['.json']);
}

function allowedAuthority(authority) {
  const match = authorityPattern.exec(authority);
  if (!match || (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535))) return false;
  const name = match[1].toLowerCase();
  return loopbackHosts.has(name) || name.endsWith('.ts.net') ||
    allowedHosts.has(name) || allowedHosts.has(authority.toLowerCase());
}

function sameOrigin(req) {
  const [primary, ...duplicates] = req.headersDistinct.host ?? [];
  const forwarded = req.headersDistinct['x-forwarded-host']?.flatMap(value => value.split(',').map(host => host.trim())) ?? [];
  const authorities = [primary, ...forwarded];
  if (!primary || duplicates.length || !authorities.every(allowedAuthority)) return false;
  const { origin } = req.headers;
  if (origin === undefined) return true;
  // Accept serialized HTTP(S) origins only. Normalize host case and default ports.
  const match = /^(https?):\/\/([^/?#]+)$/i.exec(origin);
  if (!match || !allowedAuthority(match[2])) return false;
  try {
    const actual = new URL(origin).origin;
    return authorities.some(authority => new URL(`${match[1]}://${authority}`).origin === actual);
  } catch { return false; }
}

function withinDist(file) {
  const relative = path.relative(dist, file);
  return !path.isAbsolute(relative) && !relative.split(path.sep).some(part => part.startsWith('.'));
}

async function staticFile(pathname) {
  const resolved = path.resolve(dist, '.' + pathname);
  if (!withinDist(resolved)) return { forbidden: true };
  try {
    // Check the resolved symlink target as well as the path from the request.
    const file = await realpath(resolved);
    if (!withinDist(file)) return { forbidden: true };
    const info = await stat(file);
    return info.isFile() ? { file, size: info.size } : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function acceptedEncoding(header, canCompress) {
  const qualities = new Map(header?.split(',').map(value => {
    const [name, ...parameters] = value.toLowerCase().trim().split(';');
    const q = parameters.map(parameter => parameter.trim()).find(parameter => parameter.startsWith('q='));
    const quality = q === undefined ? 1 : Number(q.slice(2));
    return [name.trim(), quality >= 0 && quality <= 1 ? quality : 0];
  }));

  // Prefer Brotli at equal quality. Explicit exclusions override the wildcard.
  const quality = name => qualities.get(name) ?? qualities.get('*') ?? 0;
  const identity = qualities.get('identity');
  if (canCompress) {
    const br = quality('br');
    const gzip = quality('gzip');
    const preferred = Math.max(br, gzip);
    if (preferred > 0 && preferred >= (identity ?? 0)) return br >= gzip ? 'br' : 'gzip';
  }
  return (identity ?? (qualities.get('*') === 0 ? 0 : 1)) > 0 ? 'identity' : null;
}

// This listener is optional and only reachable on the chosen IPv4 LAN.
const lanInterface = process.env.REPLAY_LAN_INTERFACE;
const lanPort = Number(process.env.REPLAY_LAN_PORT || '4174');
const lanAddress = lanInterface && networkInterfaces()[lanInterface]?.find(address =>
  address.family === 'IPv4' && !address.internal && address.cidr);
const lanPeers = new BlockList();
const lanAuthority = lanAddress ? `${lanAddress.address}:${lanPort}` : '';
let replayOrigin;
if (lanAddress) {
  const prefix = Number(lanAddress.cidr.split('/')[1]);
  lanPeers.addSubnet(lanAddress.address, prefix, 'ipv4');
}
// The public tunnel targets this separate loopback listener, never the training server.
const publicPort = Number(process.env.REPLAY_PUBLIC_PORT || '4175');
const publicOrigin = process.env.REPLAY_PUBLIC_ORIGIN;
const publicPage = /^\/s\/[A-Za-z0-9_-]{32}$/;
const publicData = /^\/api\/replay\/([A-Za-z0-9_-]{32})$/;
let publicReady = false;
const replayPath = /^\/replay\/[A-Za-z0-9_-]{1,128}$/;

function allowedLanReplay(req, pathname) {
  if (!lanPeers.check(req.socket.remoteAddress || '', 'ipv4') || req.headers.host !== lanAuthority ||
      (req.headers.origin && req.headers.origin !== 'http://' + lanAuthority)) return false;
  if (pathname === '/api/history') {
    const query = new URLSearchParams(req.url.split('?')[1]);
    return req.method === 'GET' && query.get('view') === 'detail' && /^[A-Za-z0-9_-]{1,128}$/.test(query.get('id') ?? '');
  }
  return (req.method === 'GET' || req.method === 'HEAD') &&
    (replayPath.test(pathname) || pathname.startsWith('/assets/') || pathname.startsWith('/solver/'));
}

async function handle(req, res, access) {
  let pathname;
  try { pathname = decodeURIComponent(req.url.split('?')[0]); }
  catch { return send(res, 400, 'Bad Request'); }
  if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(pathname) ||
      pathname.split('/').some(part => part.startsWith('.'))) return send(res, 400, 'Bad Request');

  const assets = pathname.startsWith('/assets/') || pathname.startsWith('/solver/');
  if (access === 'public') {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const replay = publicData.exec(pathname);
    if (replay && req.method === 'GET') return handleHistory.readShare(replay[1], req, res);
    if (!(publicPage.test(pathname) || assets)) return send(res, 404, 'Not Found');
  }
  if (access === 'lan' && !allowedLanReplay(req, pathname)) return send(res, 403, 'Forbidden');
  if (pathname === '/api/history') {
    if (access !== 'lan' && !sameOrigin(req)) return json(res, 403, { ok: false, error: '仅允许同源访问。' });
    const query = new URLSearchParams(req.url.split('?')[1]);
    const view = query.get('view');
    if (view === 'share') {
      if (req.method !== 'POST') return json(res, 405, { error: '请使用 POST。' });
      if (!req.headers.origin) return json(res, 403, { error: '缺少同源请求标识。' });
      if (!publicReady) return json(res, 503, { error: '此服务尚未启用公网分享。' });
      const id = query.get('id') ?? '';
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return json(res, 400, { error: '记录编号无效。' });
      const token = await handleHistory.createShare(id);
      return token ? json(res, 200, { url: new URL('/s/' + token, publicOrigin).href })
        : json(res, 404, { error: '这把尚未同步到服务器，请稍后重试。' });
    }
    if (replayOrigin && view === 'summary') res.setHeader('X-Replay-Lan-Origin', replayOrigin);
    return handleHistory(req, res);
  }
  if (replayPath.test(pathname) || publicPage.test(pathname)) res.setHeader('Referrer-Policy', 'no-referrer');
  if (pathname === '/api' || pathname.startsWith('/api/')) return send(res, 404, 'Not Found');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return send(res, 405, 'Method Not Allowed');
  }

  let served = await staticFile(pathname);
  const reserved = /^\/(api|assets|solver)(?:\/|$)/.test(pathname);
  if (!served && !reserved && !path.posix.extname(pathname)) served = await staticFile('/index.html');
  if (served?.forbidden) return send(res, 403, 'Forbidden');
  if (!served) return send(res, 404, 'Not Found');

  const extension = path.extname(served.file).toLowerCase();
  const canCompress = served.size >= 1024 && compressible.has(extension);
  const encoding = acceptedEncoding(req.headers['accept-encoding'], canCompress);
  if (canCompress || !encoding) res.setHeader('Vary', 'Accept-Encoding');
  if (!encoding) return send(res, 406, 'Not Acceptable');

  res.writeHead(200, {
    'Content-Type': mimeTypes[extension] ?? 'application/octet-stream',
    'Cache-Control': pathname.startsWith('/assets/') && path.basename(served.file) !== 'index.html'
      ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(encoding === 'identity' ? { 'Content-Length': served.size } : { 'Content-Encoding': encoding }),
  });
  if (req.method === 'HEAD') return res.end();
  const contents = createReadStream(served.file);
  // Compress the built assets without changing their URLs or rebuilding the app.
  if (encoding === 'br') {
    await pipeline(contents, createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }), res);
  } else if (encoding === 'gzip') {
    await pipeline(contents, createGzip(), res);
  } else {
    await pipeline(contents, res);
  }
}

function buildServer(access = 'private') {
  return createServer((req, res) => {
    if (stopping) {
      res.setHeader('Connection', 'close');
      return send(res, 503, 'Service Unavailable');
    }
    void handle(req, res, access).catch(() => {
      if (!res.headersSent && !res.destroyed) send(res, 500, 'Internal Server Error');
      else res.destroy();
    });
  });
}
const server = buildServer();
const lanServer = lanAddress && Number.isInteger(lanPort) && lanPort > 0 && lanPort <= 65535 ? buildServer('lan') : null;

const publicServer = publicOrigin && /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(publicOrigin) &&
  Number.isInteger(publicPort) && publicPort > 0 && publicPort <= 65535 ? buildServer('public') : null;

async function shutdown() {
  if (stopping) return;
  stopping = true;
  // Drain accepted requests on all listeners before closing SQLite.
  const close = listener => new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  try {
    await Promise.all([server, lanServer, publicServer].filter(listener => listener?.listening).map(close));
    await handleHistory.close();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.listen(port, host, () => {
  const { address, port: actualPort } = server.address();
  console.log(`GAN Cross Lab listening on ${address.includes(':') ? '[' + address + ']' : address}:${actualPort} | HISTORY_DB=${process.env.HISTORY_DB ?? historyFile + '.sqlite'}`);
});

if (lanServer) {
  lanServer.on('error', error => console.error('LAN replay listener:', error.message));
  lanServer.listen(lanPort, lanAddress.address, () => {
    replayOrigin = 'http://' + lanAuthority;
    console.log('LAN replay listening on ' + replayOrigin);
  });
} else if (lanInterface) {
  console.error('LAN replay listener unavailable: check REPLAY_LAN_INTERFACE and REPLAY_LAN_PORT.');
}

if (publicServer) {
  publicServer.on('error', error => console.error('Public replay listener:', error.message));
  publicServer.listen(publicPort, '127.0.0.1', () => {
    publicReady = true;
    console.log('Public replay listener on 127.0.0.1:' + publicPort);
  });
}

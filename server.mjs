// XuShuxi — serve the built app and persist history behind Tailscale HTTPS.
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, realpath, rename, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || '4173');
const dist = await realpath(path.resolve(process.env.DIST_DIR || 'dist'));
const historyFile = path.resolve(process.env.HISTORY_FILE || 'data/history.json');
const allowedHosts = new Set((process.env.ALLOWED_HOSTS || '').split(',').map(value => value.trim().toLowerCase()));
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const authorityPattern = /^(\[::1\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::([0-9]{1,5}))?$/i;
const historyLimit = 64 * 1024 * 1024;
const gzipHistory = promisify(gzip);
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
let writes = Promise.resolve();
let stopping = false;

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

function json(res, status, body) {
  send(res, status, JSON.stringify(body), mimeTypes['.json']);
}

function acceptsGzip(header = '') {
  return header.split(',').some(entry => {
    const [encoding, weight = 'q=1'] = entry.trim().toLowerCase().split(/\s*;\s*/);
    if (encoding !== 'gzip') return false;
    const quality = Number(/^q\s*=\s*([01](?:\.\d{0,3})?)$/.exec(weight)?.[1]);
    return quality > 0 && quality <= 1;
  });
}

async function sendHistory(res, body) {
  // Both representations vary by the request's accepted encodings.
  res.setHeader('Vary', 'Accept-Encoding');
  if (!acceptsGzip(res.req.headers['accept-encoding'])) return json(res, 200, body);
  const payload = await gzipHistory(JSON.stringify(body));
  res.setHeader('Content-Encoding', 'gzip');
  return send(res, 200, payload, mimeTypes['.json']);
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

async function history(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { ok: false, error: '仅允许同源访问。' });

  try {
    if (req.method === 'GET') {
      const handle = await open(historyFile, 'r').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!handle) return await sendHistory(res, { exists: false, records: [] });
      let records;
      try {
        records = JSON.parse(await handle.readFile('utf8'));
        if (!Array.isArray(records)) return json(res, 500, { ok: false, error: '历史文件必须是 JSON 数组。' });
        res.setHeader('X-History-Modified-Ms', String((await handle.stat()).mtimeMs));
      } finally { await handle.close(); }
      return await sendHistory(res, { exists: true, records });
    }
    if (req.method !== 'PUT' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, PUT, POST');
      return json(res, 405, { ok: false, error: '不支持的请求方法。' });
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > historyLimit) {
        req.resume();
        return json(res, 413, { ok: false, error: '历史记录超过 64 MB。' });
      }
      chunks.push(chunk);
    }
    let records;
    try { records = JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
    catch { return json(res, 400, { ok: false, error: '请求体必须是有效的 JSON。' }); }
    if (!Array.isArray(records)) return json(res, 400, { ok: false, error: '历史记录必须是 JSON 数组。' });

    const write = writes.then(async () => {
      await mkdir(path.dirname(historyFile), { recursive: true });
      const temp = `${historyFile}.${process.pid}.${randomUUID()}.tmp`;
      const handle = await open(temp, 'wx', 0o600);
      try {
        try { await handle.writeFile(JSON.stringify(records)); }
        finally { await handle.close(); }
        // Readers see the previous complete snapshot until the replacement is ready.
        await rename(temp, historyFile);
      } finally { await rm(temp, { force: true }).catch(() => {}); }
    });
    writes = write.catch(() => {});
    await write;
    return json(res, 200, { ok: true, count: records.length });
  } catch {
    if (!res.headersSent && !res.destroyed) json(res, 500, { ok: false, error: '无法读取或写入历史文件。' });
  }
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

async function handle(req, res) {
  let pathname;
  try { pathname = decodeURIComponent(req.url.split('?')[0]); }
  catch { return send(res, 400, 'Bad Request'); }
  if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(pathname) ||
      pathname.split('/').some(part => part.startsWith('.'))) return send(res, 400, 'Bad Request');

  if (pathname === '/api/history') return history(req, res);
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

  res.writeHead(200, {
    'Content-Type': mimeTypes[path.extname(served.file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': served.size,
    'Cache-Control': pathname.startsWith('/assets/') && path.basename(served.file) !== 'index.html'
      ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(served.file), res);
}

const server = createServer((req, res) => {
  if (stopping) {
    res.setHeader('Connection', 'close');
    return send(res, 503, 'Service Unavailable');
  }
  void handle(req, res).catch(() => {
    if (!res.headersSent && !res.destroyed) send(res, 500, 'Internal Server Error');
    else res.destroy();
  });
});

function shutdown() {
  if (stopping) return;
  stopping = true;
  // Drain accepted requests, including writes queued while their bodies were read.
  server.close(async error => {
    await writes;
    if (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.listen(port, host, () => {
  const { address, port: actualPort } = server.address();
  console.log(`GAN Cross Lab listening on ${address.includes(':') ? '[' + address + ']' : address}:${actualPort} | HISTORY_FILE=${historyFile}`);
});

// XuShuxi
import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function localHistory(): Plugin {
  const file = path.resolve(process.cwd(), 'data/history.json');
  const limit = 64 * 1024 * 1024;
  let writes = Promise.resolve();

  function json(res: ServerResponse, status: number, body: object) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function handle(req: Connect.IncomingMessage, res: ServerResponse) {
    const { host, origin } = req.headers;
    // Only the local app's origin can access the disk-backed API.
    if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
        (origin && origin !== `http://${host}` && origin !== `https://${host}`)) {
      return json(res, 403, { ok: false, error: '仅允许本机同源访问。' });
    }

    try {
      if (req.method === 'GET') {
        const handle = await open(file, 'r').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (!handle) return json(res, 200, { exists: false, records: [] });
        try {
          const raw = await handle.readFile('utf8');
          const records: unknown = JSON.parse(raw);
          if (!Array.isArray(records)) return json(res, 500, { ok: false, error: '历史文件必须是 JSON 数组。' });
          res.setHeader('X-History-Modified-Ms', String((await handle.stat()).mtimeMs));
          return json(res, 200, { exists: true, records });
        } finally { await handle.close(); }
      }
      if (req.method !== 'PUT' && req.method !== 'POST') {
        res.setHeader('Allow', 'GET, PUT, POST');
        return json(res, 405, { ok: false, error: '不支持的请求方法。' });
      }

      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limit) {
          req.resume();
          return json(res, 413, { ok: false, error: '历史记录超过 64 MB。' });
        }
        chunks.push(chunk);
      }
      let records: unknown;
      try { records = JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
      catch { return json(res, 400, { ok: false, error: '请求体必须是有效的 JSON。' }); }
      if (!Array.isArray(records)) return json(res, 400, { ok: false, error: '历史记录必须是 JSON 数组。' });

      // Replace the snapshot only after the temporary file has been fully written.
      const write = writes.then(async () => {
        await mkdir(path.dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, JSON.stringify(records), { flag: 'wx' });
          await rename(temp, file);
        } finally { await rm(temp, { force: true }).catch(() => {}); }
      });
      writes = write.catch(() => {});
      await write;
      return json(res, 200, { ok: true, count: records.length });
    } catch {
      if (!res.headersSent && !res.destroyed) json(res, 500, { ok: false, error: '无法读取或写入历史文件。' });
    }
  }

  function mount(middlewares: Connect.Server) {
    middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] === '/api/history') void handle(req, res);
      else next();
    });
  }

  return {
    name: 'local-training-history',
    configureServer(server) { mount(server.middlewares); },
    configurePreviewServer(server) {
      if (process.env.CUBE_PREVIEW !== '1') mount(server.middlewares);
    },
  };
}

// Serve the classic solver worker and its WASM unchanged from public/.
export default defineConfig({
  plugins: [react(), localHistory()],
  // cubing.js loads the same module in the page and its search worker.
  // Keep its dynamic imports free of Vite's document-based preload helper.
  build: { modulePreload: false },
  server: {
    strictPort: true,
    // Keep Vite's default protections and block direct access to snapshots.
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/data/history.json*'] },
  },
  preview: { strictPort: true },
});

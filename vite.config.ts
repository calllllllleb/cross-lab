// XuShuxi
import path from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHistoryApi } from './src/historyServer.ts';

function localHistory(): Plugin {
  const file = path.resolve(process.env.HISTORY_FILE || 'data/history.json');
  const handle = createHistoryApi(file, process.env.HISTORY_DB);

  function mount(middlewares: Connect.Server) {
    middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== '/api/history') return next();
      const { host, origin } = req.headers;
      if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
          (origin && origin !== `http://${host}` && origin !== `https://${host}`)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: '仅允许本机同源访问。' }));
        return;
      }
      void handle(req, res);
    });
  }

  return {
    name: 'local-training-history',
    configureServer(server) {
      mount(server.middlewares);
      server.httpServer?.once('close', () => { void handle.close().catch(console.error); });
    },
    configurePreviewServer(server) {
      if (process.env.CUBE_PREVIEW !== '1') {
        mount(server.middlewares);
        server.httpServer.once('close', () => { void handle.close().catch(console.error); });
      }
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
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/data/history.json*', '**/*.sqlite', '**/*.sqlite-*'] },
  },
  preview: { strictPort: true },
});

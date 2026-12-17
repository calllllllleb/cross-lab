// XuShuxi — bundle server analytics for the standalone MiniPC release.
import { defineConfig } from 'vite';

export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: 'src/historyServer.ts',
    outDir: 'dist-server',
    copyPublicDir: false,
    target: 'node22',
    rolldownOptions: { output: { entryFileNames: 'historyServer.mjs' } },
  },
});

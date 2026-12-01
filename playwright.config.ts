// XuShuxi
import { defineConfig } from '@playwright/test';

const preview = process.env.CUBE_PREVIEW === '1';
const baseURL = preview ? 'http://localhost:4173' : 'http://localhost:5173';

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  timeout: 60_000,
  workers: 1,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1440, height: 1000 } },
  // An existing preview server may have started with local history enabled.
  webServer: { command: preview ? 'pnpm preview' : 'pnpm dev', url: baseURL, reuseExistingServer: !preview },
  projects: ['chrome', 'msedge'].filter(c => !process.env.CUBE_BROWSER || c === process.env.CUBE_BROWSER)
    .map(channel => ({ name: channel, use: { channel,
      launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } } })),
});

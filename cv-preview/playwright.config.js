import { defineConfig } from '@playwright/test';
import { emptyDataDir, memoryDataDir } from './tests/memory-e2e-dirs.js';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/{app,inventory,memory,job-search,job-application}.spec.js',
  fullyParallel: true,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    // Use a locally installed browser without downloading a separate Chromium.
    channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge',
    headless: true,
  },
  webServer: [
    {
      command: 'npm run dev -- --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      // Never reuse a running server: it could be serving real data.
      reuseExistingServer: false,
      // Tests must never read the real career memory.
      env: { CV_STUDIO_DATA: emptyDataDir },
    },
    {
      // Memory editor tests: a synthetic database in a temp folder, reseeded by each test.
      command: 'npm run dev -- --port 4174 --strictPort',
      url: 'http://127.0.0.1:4174',
      reuseExistingServer: false,
      env: { CV_STUDIO_DATA: memoryDataDir },
    },
  ],
});

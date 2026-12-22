import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || 'test-results',
  timeout: 45_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter:'list',
  use:{baseURL:process.env.API_BASE_URL || 'http://localhost:3001'},
  projects:[
    {name:'api',testMatch:/.*\.e2e\.ts$/},
    ...(process.env.WEB_BASE_URL ? [{name:'browser',testMatch:/.*\.browser\.ts$/,
      use:{baseURL:process.env.WEB_BASE_URL,channel:process.env.PLAYWRIGHT_CHANNEL ?? 'chrome'}}] : []),
  ],
  webServer: process.env.API_BASE_URL ? undefined : {
    command:'npm run dev',port:3001,timeout:120_000,reuseExistingServer:!process.env.CI,
  },
});

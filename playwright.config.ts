import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://127.0.0.1:8787', trace: 'retain-on-failure' },
  projects: [{ name: 'celular', use: { browserName: 'chromium', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } }],
  webServer: {
    command: 'pnpm exec wrangler dev --local --env teste --ip 127.0.0.1 --port 8787',
    url: 'http://127.0.0.1:8787/api/saude',
    reuseExistingServer: false,
    timeout: 60_000,
  },
})

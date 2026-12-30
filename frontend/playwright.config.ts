import { defineConfig, devices } from '@playwright/test'

// Снимки экранов и проверка доступности в настоящем браузере: npm run visual (workflow Visual).
// Сервер подменяет tests/support/server.ts, поэтому нужен только интерфейс.
export default defineConfig({
  testDir: 'visual',
  outputDir: 'out/results',
  forbidOnly: true,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:4173',
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Europe/Moscow',
    contextOptions: { reducedMotion: 'reduce' },
  },
  webServer: { command: 'npx vite --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: true },
})

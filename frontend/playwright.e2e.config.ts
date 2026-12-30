import { defineConfig, devices } from '@playwright/test'

// Сквозные сценарии в настоящем браузере с настоящим сервером: npm run build && npm run e2e (workflow E2E).
// Сервер поднимает e2e/server.py; нужен python с зависимостями backend (requirements.txt).
// Другой интерфейс проверяют npm test (с поддельным сервером) и npm run visual (снимки и доступность).
const PORT = 8123

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'out/e2e-results',
  forbidOnly: true,
  // Повторов нет: нестабильный сценарий должен упасть, а не пройти со второго раза.
  retries: 0,
  // Сервер один на все сценарии, но у каждого своя организация.
  fullyParallel: true,
  workers: 2,
  reporter: [['list'], ['html', { outputFolder: 'out/e2e-report', open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: { command: `python e2e/server.py ${PORT}`, url: `http://127.0.0.1:${PORT}/api/health`, reuseExistingServer: false },
})

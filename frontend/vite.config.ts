import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': process.env.VITE_API_PROXY ?? 'http://localhost:8000' },
  },
  // Тесты интерфейса: npm test. Сервер подменяет tests/support/server.ts, браузер — jsdom.
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/support/setup.ts'],
    unstubGlobals: true,
    restoreMocks: true,
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      // Только типы: исполняемого кода нет.
      exclude: ['src/types.ts'],
      reporter: ['text-summary', 'text', 'lcovonly'],
      // Ниже этого проверка frontend не проходит. Растёт покрытие — поднимайте и порог.
      thresholds: { lines: 94, functions: 88, branches: 87 },
    },
  },
})

import { fileURLToPath } from 'node:url'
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
    // Страницы самой программы (desktop/ui) проверяются здесь же. Пакета Tauri в интерфейсе нет: его место занимает подмена.
    alias: {
      '@tauri-apps/api/core': fileURLToPath(new URL('./tests/support/tauri.ts', import.meta.url)),
      '@tauri-apps/api/event': fileURLToPath(new URL('./tests/support/tauri.ts', import.meta.url)),
    },
    setupFiles: ['tests/support/setup.ts'],
    unstubGlobals: true,
    restoreMocks: true,
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}', '../desktop/ui/src/*.ts'],
      allowExternal: true,
      // Только типы: исполняемого кода нет.
      exclude: ['src/types.ts'],
      reporter: ['text-summary', 'text', 'lcovonly'],
      // Ниже этого проверка frontend не проходит. Растёт покрытие — поднимайте и порог.
      thresholds: { lines: 94, functions: 88, branches: 87 },
    },
  },
})

import { defineConfig } from 'vite'

// Окно настроек — локальная страница программы (вся остальная работа идёт на сервере компании).
export default defineConfig({
  root: 'ui',
  base: './',
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2021', rollupOptions: { input: { settings: 'ui/settings.html' } } },
})

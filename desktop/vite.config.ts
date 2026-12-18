import { defineConfig } from 'vite'

// Локальные страницы программы: окно настроек и стартовая страница главного окна.
// Рабочее место раздаёт локальный движок или сервер компании.
export default defineConfig({
  root: 'ui',
  base: './',
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2021', rollupOptions: { input: { settings: 'ui/settings.html', start: 'ui/start.html' } } },
})

import type { ThemeChoice } from './types'
import { setCookie } from './i18n'

// Тема: светлая, тёмная или как в системе. На <html> стоит data-theme="light", когда тема светлая:
// цвета обеих тем — в начале styles.css. Выбор хранится в учётной записи, а в cookie — для экрана входа
// и первой отрисовки (public/boot.js).
const system = window.matchMedia('(prefers-color-scheme: light)')
let choice: ThemeChoice = 'dark'
const listeners = new Set<() => void>()

export const isLight = (c: ThemeChoice) => c === 'light' || (c === 'system' && system.matches)

function apply() {
  if (isLight(choice)) document.documentElement.dataset.theme = 'light'
  else delete document.documentElement.dataset.theme
  listeners.forEach((f) => f())
}
// Систему переключили на светлую или тёмную тему: программа меняется сразу, без перезапуска.
system.addEventListener('change', () => { if (choice === 'system') apply() })

export function applyTheme(c: ThemeChoice) { choice = c; apply() }
/** Сообщить, когда сменилась тема системы: часть цветов считается в коде (акцент, фон). */
export function onThemeChange(f: () => void): () => void { listeners.add(f); return () => { listeners.delete(f) } }
export const rememberTheme = (c: ThemeChoice) => setCookie('hra_theme', c)

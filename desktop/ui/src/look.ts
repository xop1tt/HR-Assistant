// Тема, язык и заголовок окна локальных страниц программы. Начальные значения программа кладёт в
// window.__HRA_LOOK__ до загрузки страницы, дальше они приходят вместе с состоянием.
import { invoke } from './host'
import { EN } from './en'

export interface Look { language?: 'ru' | 'en'; theme?: 'dark' | 'light' | 'system' }
declare global { interface Window { __HRA_LOOK__?: Look } }

let look: Look = window.__HRA_LOOK__ ?? {}
const system = window.matchMedia('(prefers-color-scheme: light)')

const fill = (s: string, args: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''))
/** Перевод: t`Доступна версия ${v}.` ищется в en.ts как «Доступна версия {0}.» */
export function t(s: string | TemplateStringsArray, ...args: unknown[]): string {
  const key = typeof s === 'string' ? s : s.reduce((a, part, i) => `${a}{${i - 1}}${part}`)
  return fill(look.language === 'en' ? EN[key] ?? key : key, args)
}
export const locale = () => (look.language === 'en' ? 'en-GB' : 'ru-RU')

// Тексты разметки: исходный русский текст запоминается, чтобы язык можно было сменить без перезагрузки.
const nodes: [Text, string][] = []
const attrs: [Element, string, string][] = []
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
for (let n = walker.nextNode(); n; n = walker.nextNode()) {
  const text = (n.textContent ?? '').replace(/\s+/g, ' ')
  if (/[а-яё]/i.test(text)) nodes.push([n as Text, text])
}
document.querySelectorAll('[aria-label]').forEach((el) => attrs.push([el, 'aria-label', el.getAttribute('aria-label') ?? '']))
const title = document.title

function paint() {
  const light = look.theme === 'light' || (look.theme === 'system' && system.matches)
  if (light) document.documentElement.dataset.theme = 'light'
  else delete document.documentElement.dataset.theme
  document.documentElement.lang = look.language ?? 'ru'
  document.title = t(title)
  for (const [n, s] of nodes) n.textContent = (s.startsWith(' ') ? ' ' : '') + t(s.trim()) + (s.endsWith(' ') ? ' ' : '')
  for (const [el, a, s] of attrs) el.setAttribute(a, t(s))
}

/** Настройки программы пришли или изменились. */
export function setLook(next: Look) {
  if (next.language === look.language && next.theme === look.theme) return
  look = { language: next.language, theme: next.theme }
  paint()
}

system.addEventListener('change', paint)
document.querySelectorAll<HTMLButtonElement>('[data-win]').forEach((b) =>
  b.addEventListener('click', () => { invoke('window_control', { op: b.dataset.win }).catch(() => { /* окно уже закрывается: управлять нечем */ }) }))
paint()

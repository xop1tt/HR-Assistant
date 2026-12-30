import type { Lang } from './types'
import { EN } from './i18n.en'

// Язык интерфейса. Ключ перевода — сам русский текст: tr('Сохранить'), tr`Загружено резюме: ${n}`
// (в словаре — «Загружено резюме: {0}»). Перевода нет — остаётся русский текст; сборка при этом
// не проходит (scripts/check-i18n.mjs). Имена, вакансии и тексты резюме через tr не идут и не переводятся.
//
// Язык хранится в учётной записи, а для экрана входа и сервера — в cookie: сервер по ней отвечает
// на том же языке. При смене языка страница загружается заново.
export function getCookie(name: string): string {
  return new RegExp(`(?:^|; )${name}=([^;]*)`).exec(document.cookie)?.[1] ?? ''
}
export function setCookie(name: string, value: string) {
  document.cookie = `${name}=${value}; path=/; max-age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
}

export const LANG: Lang = getCookie('hra_lang') === 'en' ? 'en' : 'ru'
/** Для дат, чисел и сортировки. */
export const LOCALE = LANG === 'en' ? 'en-GB' : 'ru-RU'
document.documentElement.lang = LANG

/** Сменить язык: страница загрузится заново. */
export function switchLang(lang: Lang) {
  setCookie('hra_lang', lang)
  location.reload()
}

const fill = (s: string, args: readonly unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''))

export function tr(s: string | TemplateStringsArray, ...args: unknown[]): string {
  const key = typeof s === 'string' ? s : s.reduce((a, part, i) => `${a}{${i - 1}}${part}`)
  return fill(LANG === 'en' ? EN[key] ?? key : key, args)
}

/** Число и слово: plural(3, 'кандидат', 'кандидата', 'кандидатов') → «кандидата». В словаре — «candidate|candidates». */
export function plural(n: number, one: string, few: string, many: string): string {
  if (LANG === 'en') {
    const [single = one, multi = many] = (EN[`${one}|${few}|${many}`] ?? `${one}|${many}`).split('|')
    return Math.abs(n) === 1 ? single : multi
  }
  const m10 = n % 10, m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

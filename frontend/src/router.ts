import { useCallback, useEffect, useRef, useState } from 'react'

// Маршруты живут в location.hash, чтобы работали «назад», «вперёд» и ссылки внутри программы
// без отдельной библиотеки и без настройки сервера.
export type SettingsSection = 'appearance' | 'ai' | 'ai-limits' | 'sources' | 'users' | 'security' | 'data' | 'transfer' | 'app' | 'account' | 'help' | 'support' | 'updates'
export type VacancyTab = 'candidates' | 'overview'
export type Route =
  | { page: 'today' }
  // Без vacancyId — список вакансий; с ним — страница вакансии или кандидата.
  | { page: 'vacancies'; vacancyId?: string; candidateId?: string; tab?: VacancyTab }
  | { page: 'candidates' }
  // ids — 2–5 кандидатов для сравнения рядом; без ids показывается матрица всех кандидатов.
  | { page: 'compare'; vacancyId: string; ids?: string[] }
  // Разбор по одному: очередь кандидатов без решения, candidateId — текущий.
  | { page: 'triage'; vacancyId: string; candidateId?: string }
  | { page: 'reports' }
  // focus — настройка, которую нужно показать и подсветить (helpTargets.ts), а в «Помощи» — тема или ответ.
  | { page: 'settings'; section?: SettingsSection; focus?: string }

const ID = /^[A-Za-z0-9_-]{1,64}$/
export const MAX_COMPARE = 5
export const SECTIONS: SettingsSection[] = ['appearance', 'ai', 'ai-limits', 'sources', 'users', 'security', 'data', 'transfer', 'app', 'account', 'help', 'support', 'updates']

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (!parts.length || parts[0] === 'today') return { page: 'today' }
  if (parts[0] === 'vacancies') return { page: 'vacancies' }
  if (parts[0] === 'candidates') return { page: 'candidates' }
  if (parts[0] === 'reports') return { page: 'reports' }
  // Старые адреса «#/ai» и «#/users» ведут в соответствующие разделы настроек.
  if (parts[0] === 'users') return { page: 'settings', section: 'users' }
  if (parts[0] === 'ai') return { page: 'settings', section: 'ai' }
  if (parts[0] === 'settings') {
    // Прежние «Состояние системы» и «О программе». Адрес system открывает пункт меню программы «Проверить обновления».
    if (parts[1] === 'system' || parts[1] === 'about') return { page: 'settings', section: 'updates' }
    const s = parts[1] as SettingsSection | undefined
    if (!s || !SECTIONS.includes(s)) return { page: 'settings' }
    return parts[2] && ID.test(parts[2]) ? { page: 'settings', section: s, focus: parts[2] } : { page: 'settings', section: s }
  }
  if (parts[0] === 'v' && parts[1] && ID.test(parts[1])) {
    if (parts[2] === 'triage') {
      return parts[3] && ID.test(parts[3]) ? { page: 'triage', vacancyId: parts[1], candidateId: parts[3] } : { page: 'triage', vacancyId: parts[1] }
    }
    if (parts[2] === 'compare') {
      const ids = (parts[3] ?? '').split(',').filter((x) => ID.test(x)).slice(0, MAX_COMPARE)
      return ids.length >= 2 ? { page: 'compare', vacancyId: parts[1], ids } : { page: 'compare', vacancyId: parts[1] }
    }
    if (parts[2] === 'c' && parts[3] && ID.test(parts[3])) return { page: 'vacancies', vacancyId: parts[1], candidateId: parts[3] }
    if (parts[2] === 'overview') return { page: 'vacancies', vacancyId: parts[1], tab: 'overview' }
    return { page: 'vacancies', vacancyId: parts[1] }
  }
  return { page: 'today' }
}

export function formatRoute(r: Route): string {
  switch (r.page) {
    case 'today': return '#/'
    case 'candidates': return '#/candidates'
    case 'reports': return '#/reports'
    case 'settings': return r.section ? `#/settings/${r.section}${r.focus ? `/${r.focus}` : ''}` : '#/settings'
    case 'triage': return r.candidateId ? `#/v/${r.vacancyId}/triage/${r.candidateId}` : `#/v/${r.vacancyId}/triage`
    case 'compare': return r.ids?.length ? `#/v/${r.vacancyId}/compare/${r.ids.join(',')}` : `#/v/${r.vacancyId}/compare`
    default:
      if (!r.vacancyId) return '#/vacancies'
      if (r.candidateId) return `#/v/${r.vacancyId}/c/${r.candidateId}`
      return r.tab === 'overview' ? `#/v/${r.vacancyId}/overview` : `#/v/${r.vacancyId}`
  }
}

// Кто может не пустить со страницы: окно настроек, пока в нём есть несохранённые изменения.
let leaveGuard: (() => boolean) | null = null
export function setLeaveGuard(f: () => boolean): () => void {
  leaveGuard = f
  return () => { if (leaveGuard === f) leaveGuard = null }
}
/** Можно ли уйти с текущего экрана. Если нет, окно настроек само показывает почему. */
export const canLeave = () => leaveGuard?.() ?? true

export function useRoute(): [Route, (r: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash))
  const shown = useRef(window.location.hash)
  useEffect(() => {
    // «Назад» и ссылки меняют адрес сами: если уйти нельзя, возвращаем прежний.
    const on = () => {
      if (window.location.hash === shown.current) return
      if (!canLeave()) { window.history.pushState(null, '', shown.current || '#/'); return }
      shown.current = window.location.hash
      setRoute(parseRoute(window.location.hash))
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const go = useCallback((r: Route, replace = false) => {
    const h = formatRoute(r)
    if (h === window.location.hash || (h === '#/' && !window.location.hash)) return
    if (!canLeave()) return
    if (replace) {
      window.history.replaceState(null, '', h)
      shown.current = h
      setRoute(parseRoute(h))
    } else {
      window.location.hash = h
    }
  }, [])
  return [route, go]
}

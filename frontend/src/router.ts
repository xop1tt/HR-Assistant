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

// «#/settings/раздел/что-показать». Прежние «Состояние системы» и «О программе» ведут
// в «Обновления»; адрес system открывает и пункт меню «Проверить обновления».
function parseSettings(name: string | undefined, focus: string | undefined): Route {
  if (name === 'system' || name === 'about') return { page: 'settings', section: 'updates' }
  const section = SECTIONS.find((x) => x === name)
  if (!section) return { page: 'settings' }
  return focus && ID.test(focus) ? { page: 'settings', section, focus } : { page: 'settings', section }
}

// «#/v/вакансия/…»: разбор, сравнение, кандидат, обзор.
function parseVacancy(vacancyId: string, view: string | undefined, arg = ''): Route {
  const candidateId = ID.test(arg) ? arg : ''
  if (view === 'triage') return candidateId ? { page: 'triage', vacancyId, candidateId } : { page: 'triage', vacancyId }
  if (view === 'compare') {
    const ids = arg.split(',').filter((x) => ID.test(x)).slice(0, MAX_COMPARE)
    return ids.length >= 2 ? { page: 'compare', vacancyId, ids } : { page: 'compare', vacancyId }
  }
  if (view === 'c' && candidateId) return { page: 'vacancies', vacancyId, candidateId }
  if (view === 'overview') return { page: 'vacancies', vacancyId, tab: 'overview' }
  return { page: 'vacancies', vacancyId }
}

export function parseRoute(hash: string): Route {
  const [page, id, view, arg] = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  switch (page) {
    case 'vacancies': return { page: 'vacancies' }
    case 'candidates': return { page: 'candidates' }
    case 'reports': return { page: 'reports' }
    // Старые адреса «#/ai» и «#/users» ведут в соответствующие разделы настроек.
    case 'users': return { page: 'settings', section: 'users' }
    case 'ai': return { page: 'settings', section: 'ai' }
    case 'settings': return parseSettings(id, view)
    case 'v': return id && ID.test(id) ? parseVacancy(id, view, arg) : { page: 'today' }
    default: return { page: 'today' }
  }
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
    const hash = formatRoute(r)
    if (hash === window.location.hash || (hash === '#/' && !window.location.hash)) return
    if (!canLeave()) return
    if (replace) {
      window.history.replaceState(null, '', hash)
      shown.current = hash
      setRoute(parseRoute(hash))
    } else {
      window.location.hash = hash
    }
  }, [])
  return [route, go]
}

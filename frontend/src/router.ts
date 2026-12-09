import { useCallback, useEffect, useState } from 'react'

// Маршруты живут в location.hash, чтобы работали «назад», «вперёд» и ссылки внутри программы
// без отдельной библиотеки и без настройки сервера.
export type Route =
  | { page: 'vacancies'; vacancyId?: string; candidateId?: string }
  // ids — 2–5 кандидатов для сравнения рядом; без ids показывается матрица всех кандидатов.
  | { page: 'compare'; vacancyId: string; ids?: string[] }
  // Разбор по одному: очередь кандидатов без решения, candidateId — текущий.
  | { page: 'triage'; vacancyId: string; candidateId?: string }
  | { page: 'reports' }
  | { page: 'users' }
  | { page: 'ai' }
  | { page: 'settings' }

const ID = /^[A-Za-z0-9_-]{1,64}$/
export const MAX_COMPARE = 5

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'reports') return { page: 'reports' }
  if (parts[0] === 'users') return { page: 'users' }
  if (parts[0] === 'ai') return { page: 'ai' }
  if (parts[0] === 'settings') return { page: 'settings' }
  if (parts[0] === 'v' && parts[1] && ID.test(parts[1])) {
    if (parts[2] === 'triage') {
      return parts[3] && ID.test(parts[3]) ? { page: 'triage', vacancyId: parts[1], candidateId: parts[3] } : { page: 'triage', vacancyId: parts[1] }
    }
    if (parts[2] === 'compare') {
      const ids = (parts[3] ?? '').split(',').filter((x) => ID.test(x)).slice(0, MAX_COMPARE)
      return ids.length >= 2 ? { page: 'compare', vacancyId: parts[1], ids } : { page: 'compare', vacancyId: parts[1] }
    }
    if (parts[2] === 'c' && parts[3] && ID.test(parts[3])) return { page: 'vacancies', vacancyId: parts[1], candidateId: parts[3] }
    return { page: 'vacancies', vacancyId: parts[1] }
  }
  return { page: 'vacancies' }
}

export function formatRoute(r: Route): string {
  switch (r.page) {
    case 'reports': return '#/reports'
    case 'users': return '#/users'
    case 'ai': return '#/ai'
    case 'settings': return '#/settings'
    case 'triage': return r.candidateId ? `#/v/${r.vacancyId}/triage/${r.candidateId}` : `#/v/${r.vacancyId}/triage`
    case 'compare': return r.ids?.length ? `#/v/${r.vacancyId}/compare/${r.ids.join(',')}` : `#/v/${r.vacancyId}/compare`
    default:
      if (!r.vacancyId) return '#/'
      return r.candidateId ? `#/v/${r.vacancyId}/c/${r.candidateId}` : `#/v/${r.vacancyId}`
  }
}

export function useRoute(): [Route, (r: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash))
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const go = useCallback((r: Route, replace = false) => {
    const h = formatRoute(r)
    if (h === window.location.hash) return
    if (replace) {
      window.history.replaceState(null, '', h)
      setRoute(parseRoute(h))
    } else {
      window.location.hash = h
    }
  }, [])
  return [route, go]
}

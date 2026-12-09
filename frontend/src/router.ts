import { useCallback, useEffect, useState } from 'react'

// Маршруты живут в location.hash, чтобы работали «назад», «вперёд» и ссылки внутри программы
// без отдельной библиотеки и без настройки сервера.
export type Route =
  | { page: 'vacancies'; vacancyId?: string; candidateId?: string }
  | { page: 'compare'; vacancyId: string }
  | { page: 'reports' }
  | { page: 'users' }

const ID = /^[A-Za-z0-9_-]{1,64}$/

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'reports') return { page: 'reports' }
  if (parts[0] === 'users') return { page: 'users' }
  if (parts[0] === 'v' && parts[1] && ID.test(parts[1])) {
    if (parts[2] === 'compare') return { page: 'compare', vacancyId: parts[1] }
    if (parts[2] === 'c' && parts[3] && ID.test(parts[3])) return { page: 'vacancies', vacancyId: parts[1], candidateId: parts[3] }
    return { page: 'vacancies', vacancyId: parts[1] }
  }
  return { page: 'vacancies' }
}

export function formatRoute(r: Route): string {
  switch (r.page) {
    case 'reports': return '#/reports'
    case 'users': return '#/users'
    case 'compare': return `#/v/${r.vacancyId}/compare`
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

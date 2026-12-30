import { LOCALE, tr } from './i18n'
import type { Candidate, Decision } from './types'
import { candName } from './ui'

// Общие фильтры и сортировка списка кандидатов: одинаково работают в списке слева и в матрице.
export type Sort = 'score' | 'name' | 'date'
export interface Filters { q: string; decision: 'all' | 'none' | Decision; sort: Sort }
export const DEFAULT_FILTERS: Filters = { q: '', decision: 'all', sort: 'score' }

export type Group = 'good' | 'mid' | 'bad' | 'pending' | 'error'
export const GROUPS: { id: Group; label: string }[] = [
  { id: 'good', label: tr('Сильные') },
  { id: 'mid', label: tr('Под вопросом') },
  { id: 'bad', label: tr('Не проходят') },
  { id: 'pending', label: tr('Идёт анализ') },
  { id: 'error', label: tr('Ошибка анализа') },
]

export function groupOf(c: Candidate): Group {
  if (c.status === 'error') return 'error'
  if (c.status !== 'done' || !c.recommendation) return 'pending'
  return c.recommendation
}

export function isFiltered(f: Filters): boolean {
  return f.q.trim() !== '' || f.decision !== 'all'
}

export function applyFilters<T extends Candidate>(list: T[], f: Filters): T[] {
  const query = f.q.trim().toLowerCase()
  const out = list.filter((c) => {
    if (query && !candName(c).toLowerCase().includes(query) && !c.file_name.toLowerCase().includes(query)) return false
    if (f.decision === 'none') return !c.decision
    if (f.decision !== 'all') return c.decision === f.decision
    return true
  })
  const byName = (a: T, b: T) => candName(a).localeCompare(candName(b), LOCALE)
  if (f.sort === 'name') return out.toSorted(byName)
  if (f.sort === 'date') return out.toSorted((a, b) => b.created_at.localeCompare(a.created_at))
  return out.toSorted((a, b) => (b.score ?? -1) - (a.score ?? -1) || byName(a, b))
}

import { tr } from '../i18n'
import type { Filters } from '../listing'

export function ListFilters({ value, onChange, compact }: { value: Filters; onChange: (f: Filters) => void; compact?: boolean }) {
  const set = (patch: Partial<Filters>) => onChange({ ...value, ...patch })
  return (
    <div className={compact ? 'filters compact' : 'filters'} role="search">
      <input type="search" placeholder={tr('Имя кандидата')} aria-label={tr('Поиск кандидата')}
        value={value.q} onChange={(e) => set({ q: e.target.value })} />
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <select aria-label={tr('Фильтр по решению')} value={value.decision} onChange={(e) => set({ decision: e.target.value as Filters['decision'] })}>
          <option value="all">{tr('Все решения')}</option>
          <option value="none">{tr('Без решения')}</option>
          <option value="invite">{tr('Интервью')}</option>
          <option value="reserve">{tr('Резерв')}</option>
          <option value="reject">{tr('Отказ')}</option>
        </select>
        <select aria-label={tr('Сортировка')} value={value.sort} onChange={(e) => set({ sort: e.target.value as Filters['sort'] })}>
          <option value="score">{tr('По баллу')}</option>
          <option value="name">{tr('По имени')}</option>
          <option value="date">{tr('Сначала новые')}</option>
        </select>
      </div>
    </div>
  )
}

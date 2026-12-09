import type { Filters } from '../listing'

export function ListFilters({ value, onChange, compact }: { value: Filters; onChange: (f: Filters) => void; compact?: boolean }) {
  const set = (patch: Partial<Filters>) => onChange({ ...value, ...patch })
  return (
    <div className={compact ? 'filters compact' : 'filters'} role="search">
      <input type="search" placeholder="Поиск по имени или файлу" aria-label="Поиск кандидата"
        value={value.q} onChange={(e) => set({ q: e.target.value })} />
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <select aria-label="Фильтр по решению" value={value.decision} onChange={(e) => set({ decision: e.target.value as Filters['decision'] })}>
          <option value="all">Все решения</option>
          <option value="none">Без решения</option>
          <option value="invite">Интервью</option>
          <option value="reserve">Резерв</option>
          <option value="reject">Отказ</option>
        </select>
        <select aria-label="Сортировка" value={value.sort} onChange={(e) => set({ sort: e.target.value as Filters['sort'] })}>
          <option value="score">По баллу</option>
          <option value="name">По имени</option>
          <option value="date">Сначала новые</option>
        </select>
      </div>
    </div>
  )
}

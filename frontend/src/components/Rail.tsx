import type { User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'

// Полоса разделов слева: основные разделы с количеством, внизу настройки и сворачивание.
export function Rail({ user, route, vacancyId, counts, collapsed, onToggle, go }: {
  user: User; route: Route; vacancyId: string | null; counts: { vacancies: number; candidates: number }
  collapsed: boolean; onToggle: () => void; go: (r: Route) => void
}) {
  const inVacancy = route.page === 'vacancies' && !!route.vacancyId
  const link = (icon: IconName, label: string, on: boolean, onClick: () => void, opts: { count?: number; disabled?: boolean; title?: string } = {}) => (
    <button className={on ? 'rail-link on' : 'rail-link'} aria-current={on ? 'page' : undefined} disabled={opts.disabled}
      title={collapsed ? label : opts.title} onClick={onClick}>
      <Icon name={icon} /><span className="label">{label}</span>
      {opts.count !== undefined && <span className="cnt" aria-label={`${opts.count}`}>{opts.count}</span>}
    </button>
  )
  return (
    <nav className={collapsed ? 'rail collapsed' : 'rail'} aria-label="Разделы">
      <div className="rail-brand">
        <span className="logo" aria-hidden="true">HR</span>
        <span className="txt">HR Assistant<span className="org">{user.local_mode ? 'Мой компьютер' : user.organization_name}</span></span>
      </div>
      {link('home', 'Сегодня', route.page === 'today', () => go({ page: 'today' }))}
      {link('brief', 'Вакансии', route.page === 'vacancies' || route.page === 'triage', () => go({ page: 'vacancies' }), { count: counts.vacancies })}
      {link('users', 'Кандидаты', route.page === 'candidates', () => go({ page: 'candidates' }), { count: counts.candidates })}
      {link('cols', 'Сравнение', route.page === 'compare', () => vacancyId && go({ page: 'compare', vacancyId }),
        { disabled: !vacancyId, title: vacancyId ? (inVacancy ? 'Матрица кандидатов этой вакансии' : 'Матрица последней открытой вакансии') : 'Сначала откройте вакансию' })}
      {link('chart', 'Отчёты', route.page === 'reports', () => go({ page: 'reports' }))}
      <div className="rail-bottom">
        {link('gear', 'Настройки', route.page === 'settings', () => go({ page: 'settings' }))}
        {link(collapsed ? 'expand' : 'collapse', collapsed ? 'Развернуть меню' : 'Свернуть меню', false, onToggle)}
      </div>
    </nav>
  )
}

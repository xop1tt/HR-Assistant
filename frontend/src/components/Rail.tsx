import type { User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'
import { MenuButton } from './Overlay'
import { SOURCE_LINK, initials } from './TopBar'

// Полоса разделов слева: сверху учётная запись, затем разделы с количеством, внизу настройки.
// Кнопка сворачивания внизу, а на macOS в программе — в заголовке окна (hideToggle).
export function Rail({ user, route, vacancyId, counts, collapsed, onToggle, hideToggle, settingsOpen, go, onChangePassword, onLogout }: {
  user: User; route: Route; vacancyId: string | null; counts: { vacancies: number; candidates: number }
  collapsed: boolean; onToggle: () => void; hideToggle?: boolean; settingsOpen?: boolean; go: (r: Route) => void
  onChangePassword: () => void; onLogout: () => void
}) {
  const inVacancy = route.page === 'vacancies' && !!route.vacancyId
  const link = (icon: IconName, label: string, on: boolean, onClick: () => void, opts: { count?: number; disabled?: boolean; title?: string } = {}) => (
    <button className={on ? 'rail-link on' : 'rail-link'} aria-current={on ? 'page' : undefined} disabled={opts.disabled}
      title={collapsed ? label : opts.title} onClick={onClick}>
      <Icon name={icon} /><span className="label">{label}</span>
      {opts.count !== undefined && <span className="cnt" aria-label={`${opts.count}`}>{opts.count}</span>}
    </button>
  )
  const admin = user.role === 'admin'
  const who = user.name || user.email
  const sub = user.local_mode ? 'Мой компьютер' : `${user.organization_name} · ${admin ? 'владелец' : 'рекрутер'}`
  return (
    <nav className={collapsed ? 'rail collapsed' : 'rail'} aria-label="Разделы">
      <div className="rail-me">
        <MenuButton label={`Учётная запись: ${who}`} title={`${who} · ${sub}`} className="me-btn" floating align="left" icon={<>
          <span className="avatar" aria-hidden="true">{initials(who)}</span>
          <span className="who"><b>{who}</b><span>{sub}</span></span>
          <Icon name="updown" /></>}>
          {(close) => <>
            <div className="menu-head">{user.local_mode ? 'Работа на этом компьютере, данные хранятся здесь' : `${user.email} · ${user.organization_name}`}</div>
            {!user.local_mode && <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'settings', section: 'account' }) }}><Icon name="user" />Учётная запись</button>}
            <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'settings', section: 'appearance' }) }}><Icon name="palette" />Внешний вид</button>
            {!user.local_mode && <button className="menu-item" role="menuitem" onClick={() => { close(); onChangePassword() }}><Icon name="lock" />Сменить пароль</button>}
            <a className="menu-item" role="menuitem" href={SOURCE_LINK} target="_blank" rel="noreferrer" onClick={close}><Icon name="code" />Исходный код (AGPL-3.0)</a>
            {!user.local_mode && <><div className="menu-sep" /><button className="menu-item" role="menuitem" onClick={() => { close(); onLogout() }}><Icon name="logout" />Выйти</button></>}
          </>}
        </MenuButton>
      </div>
      {link('home', 'Сегодня', route.page === 'today', () => go({ page: 'today' }))}
      {link('brief', 'Вакансии', route.page === 'vacancies' || route.page === 'triage', () => go({ page: 'vacancies' }), { count: counts.vacancies })}
      {link('users', 'Кандидаты', route.page === 'candidates', () => go({ page: 'candidates' }), { count: counts.candidates })}
      {link('cols', 'Сравнение', route.page === 'compare', () => vacancyId && go({ page: 'compare', vacancyId }),
        { disabled: !vacancyId, title: vacancyId ? (inVacancy ? 'Матрица кандидатов этой вакансии' : 'Матрица последней открытой вакансии') : 'Сначала откройте вакансию' })}
      {link('chart', 'Отчёты', route.page === 'reports', () => go({ page: 'reports' }))}
      <div className="rail-bottom">
        {link('gear', 'Настройки', !!settingsOpen || route.page === 'settings', () => go({ page: 'settings' }))}
        {!hideToggle && link(collapsed ? 'expand' : 'collapse', collapsed ? 'Развернуть меню' : 'Свернуть меню', false, onToggle)}
      </div>
    </nav>
  )
}

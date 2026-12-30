import { tr } from '../i18n'
import type { User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'
import { MenuButton, useToast } from './Overlay'
import { Avatar } from './Account'
import { desktopCommand, useDesktop } from '../desktop'

// Обновление скачано и проверено: нажатие закрывает программу, ставит новую версию и открывает её снова.
// Цвет постоянный (--update), от акцентного не зависит. Пока программа перепроверяет канал, ставить нельзя.
function UpdateButton() {
  const program = useDesktop()
  const toast = useToast()
  const installing = program?.phase === 'installing'
  if (!program || (program.update_mode ?? 'auto') !== 'auto' || !(installing || program.ready_version)) return null
  const label = installing ? tr('Перезапускаю…') : tr('Перезапустить для обновления')
  const restart = async () => {
    const err = await desktopCommand('install')
    if (err) toast(err, 'error')
  }
  return (
    <button className="rail-update" aria-label={label} title={installing ? label : tr`${label}: версия ${program.ready_version} скачана`}
      disabled={program.phase !== 'ready'} onClick={restart}>
      <Icon name="refresh" /><span className="label">{label}</span>
    </button>
  )
}

// Полоса разделов слева: разделы, внизу учётная запись (в её меню — учётная запись, настройки и выход).
// Сворачивает её кнопка в заголовке окна (TitleBar.tsx).
export function Rail({ user, route, vacancyId, counts, collapsed, go, onLogout }: {
  user: User; route: Route; vacancyId: string | null; counts: { vacancies: number; candidates: number }
  collapsed: boolean; go: (r: Route) => void
  onLogout: () => void
}) {
  const inVacancy = route.page === 'vacancies' && Boolean(route.vacancyId)
  const link = (icon: IconName, label: string, on: boolean, onClick: () => void, opts: { count?: number; disabled?: boolean; title?: string } = {}) => (
    <button className={on ? 'rail-link on' : 'rail-link'} aria-current={on ? 'page' : undefined} disabled={opts.disabled}
      title={collapsed ? label : opts.title} onClick={onClick}>
      <Icon name={icon} /><span className="label">{label}</span>
      {opts.count !== undefined && <span className="cnt" aria-label={`${opts.count}`}>{opts.count}</span>}
    </button>
  )
  const admin = user.role === 'admin'
  const who = user.name || user.email
  const sub = user.local_mode ? tr('Мой компьютер') : `${user.organization_name} · ${admin ? tr('владелец') : tr('рекрутер')}`
  return (
    <nav className={collapsed ? 'rail collapsed' : 'rail'} aria-label={tr('Разделы')}>
      {link('home', tr('Сегодня'), route.page === 'today', () => go({ page: 'today' }))}
      {link('brief', tr('Вакансии'), route.page === 'vacancies' || route.page === 'triage', () => go({ page: 'vacancies' }), { count: counts.vacancies })}
      {link('users', tr('Кандидаты'), route.page === 'candidates', () => go({ page: 'candidates' }), { count: counts.candidates })}
      {link('cols', tr('Матрица'), route.page === 'compare', () => vacancyId && go({ page: 'compare', vacancyId }),
        { disabled: !vacancyId, title: vacancyId ? (inVacancy ? tr('Матрица кандидатов этой вакансии') : tr('Матрица последней открытой вакансии')) : tr('Сначала откройте вакансию') })}
      {link('chart', tr('Отчёты'), route.page === 'reports', () => go({ page: 'reports' }))}
      <div className="rail-bottom">
        <UpdateButton />
        <div className="rail-me">
          <MenuButton label={tr`Учётная запись: ${who}`} title={`${who} · ${sub}`} className="me-btn" floating align="left" icon={<>
            <Avatar user={user} />
            <span className="who"><b>{who}</b><span>{sub}</span></span>
            <Icon name="updown" /></>}>
            {(close) => <>
              <div className="menu-head">{user.local_mode ? tr('Работа на этом компьютере, данные хранятся здесь') : `${user.email} · ${user.organization_name}`}</div>
              <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'settings', section: 'account' }) }}><Icon name="user" />{tr('Учётная запись')}</button>
              <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'settings' }) }}><Icon name="gear" />{tr('Настройки')}</button>
              <div className="menu-sep" /><button className="menu-item" role="menuitem" onClick={() => { close(); onLogout() }}><Icon name="logout" />{tr('Выйти')}</button>
            </>}
          </MenuButton>
        </div>
      </div>
    </nav>
  )
}

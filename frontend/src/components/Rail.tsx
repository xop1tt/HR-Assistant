import { useState } from 'react'
import type { User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'

const SOURCE_URL = 'https://github.com/xop1tt/HR-Assistant'
const KEY = 'hra.railCollapsed'

export function Rail({ user, route, vacancyId, go, onNewVacancy, onChangePassword, onLogout }: {
  user: User; route: Route; vacancyId: string | null; go: (r: Route) => void
  onNewVacancy: () => void; onChangePassword: () => void; onLogout: () => void
}) {
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(KEY) === '1' } catch { return false } })
  const [menuOpen, setMenuOpen] = useState(false)
  const toggle = () => setCollapsed((v) => { try { localStorage.setItem(KEY, v ? '0' : '1') } catch { /* нет хранилища */ } return !v })

  const link = (icon: IconName, label: string, on: boolean, onClick: () => void, disabled = false, title?: string) => (
    <button className={on ? 'rail-link on' : 'rail-link'} aria-current={on ? 'page' : undefined} disabled={disabled}
      title={collapsed ? label : title} onClick={onClick}>
      <Icon name={icon} /><span className="label">{label}</span>
    </button>
  )

  return (
    <nav className={collapsed ? 'rail collapsed' : 'rail'} aria-label="Разделы">
      <div className="rail-brand">
        <span className="txt">HR Assistant<span className="org">{user.organization_name}</span></span>
      </div>
      {link('brief', 'Вакансии', route.page === 'vacancies', () => go({ page: 'vacancies', vacancyId: vacancyId ?? undefined }))}
      {link('triage', 'Разбор по одному', route.page === 'triage', () => vacancyId && go({ page: 'triage', vacancyId }), !vacancyId, 'Сначала выберите вакансию')}
      {link('cols', 'Сравнение', route.page === 'compare', () => vacancyId && go({ page: 'compare', vacancyId }), !vacancyId, 'Сначала выберите вакансию')}
      {link('plus', 'Новая вакансия', false, onNewVacancy)}
      {link('chart', 'Отчёты', route.page === 'reports', () => go({ page: 'reports' }))}
      {user.role === 'admin' && !user.local_mode && link('org', 'Пользователи', route.page === 'users', () => go({ page: 'users' }))}
      {user.role === 'admin' && link('chip', 'Настройки ИИ', route.page === 'ai', () => go({ page: 'ai' }))}
      <span className="rail-sp" />
      {link('gear', 'Настройки', route.page === 'settings', () => go({ page: 'settings' }))}
      {link(collapsed ? 'expand' : 'collapse', 'Свернуть меню', false, toggle)}
      <div className="rail-user" onKeyDown={(e) => { if (e.key === 'Escape') setMenuOpen(false) }}>
        <button className="rail-link" aria-haspopup="true" aria-expanded={menuOpen} title={collapsed ? user.name || user.email : undefined}
          onClick={() => setMenuOpen(!menuOpen)}>
          <Icon name="user" /><span className="label" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.name || user.email}</span>
        </button>
        {menuOpen && <div className="menu-list" onClick={() => setMenuOpen(false)}>
          <div className="muted small pad-s">{user.local_mode ? 'Работа на этом компьютере' : `${user.organization_name} · ${user.role === 'admin' ? 'владелец' : 'рекрутер'}`}</div>
          {!user.local_mode && <button className="menu-item" onClick={onChangePassword}>Сменить пароль</button>}
          <a className="menu-item" href={SOURCE_URL} target="_blank" rel="noreferrer">Исходный код (AGPL-3.0)</a>
          {!user.local_mode && <button className="menu-item" onClick={onLogout}>Выйти</button>}
        </div>}
      </div>
    </nav>
  )
}

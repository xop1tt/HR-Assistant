import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { AIBudget, CandidateListItem, Today, User, VacancySummary } from '../types'
import type { Route } from '../router'
import { plural } from '../ui'
import { Icon, type IconName } from './Icon'
import { MenuButton, useDialogFocus } from './Overlay'

const SOURCE_URL = 'https://github.com/xop1tt/HR-Assistant'
export type Crumb = { label: string; to?: Route }

const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join('') || '?'

// Верхняя панель: где я (хлебные крошки), поиск и команды (Ctrl+K), уведомления, учётная запись.
export function TopBar({ user, crumbs, vacancies, go, onNewVacancy, onChangePassword, onLogout }: {
  user: User; crumbs: Crumb[]; vacancies: VacancySummary[]; go: (r: Route) => void
  onNewVacancy: () => void; onChangePassword: () => void; onLogout: () => void
}) {
  const [palette, setPalette] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const admin = user.role === 'admin'
  const roleLabel = user.local_mode ? 'на этом компьютере' : admin ? 'владелец' : 'рекрутер'

  return (
    <header className="topbar no-print">
      <nav className="crumbs" aria-label="Вы здесь">
        <ol>
          {crumbs.map((c, i) => (
            <li key={i}>{c.to && i < crumbs.length - 1
              ? <button onClick={() => go(c.to!)}>{c.label}</button>
              : <span className="cur" aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c.label}</span>}</li>
          ))}
        </ol>
      </nav>
      <button className="search-btn" onClick={() => setPalette(true)} aria-label="Поиск вакансий и кандидатов, Ctrl+K">
        <Icon name="search" /><span className="lbl">Поиск вакансий и кандидатов</span><kbd>Ctrl K</kbd>
      </button>
      <Notifications go={go} admin={admin} />
      <MenuButton label="Учётная запись" className="me-btn" icon={<>
        <span className="avatar" aria-hidden="true">{initials(user.name || user.email)}</span>
        <span className="who"><b>{user.name || user.email}</b><span>{roleLabel}</span></span></>}>
        {(close) => <>
          <div className="menu-head">{user.local_mode ? 'Работа на этом компьютере, данные хранятся здесь' : `${user.email} · ${user.organization_name}`}</div>
          <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'settings', section: 'appearance' }) }}><Icon name="palette" />Внешний вид</button>
          {!user.local_mode && <button className="menu-item" role="menuitem" onClick={() => { close(); onChangePassword() }}><Icon name="lock" />Сменить пароль</button>}
          <a className="menu-item" role="menuitem" href={SOURCE_URL} target="_blank" rel="noreferrer" onClick={close}><Icon name="code" />Исходный код (AGPL-3.0)</a>
          {!user.local_mode && <><div className="menu-sep" /><button className="menu-item" role="menuitem" onClick={() => { close(); onLogout() }}><Icon name="logout" />Выйти</button></>}
        </>}
      </MenuButton>
      {palette && <CommandPalette user={user} vacancies={vacancies} go={go} onNewVacancy={onNewVacancy} onChangePassword={onChangePassword} onClose={() => setPalette(false)} />}
    </header>
  )
}

// ---------- Уведомления: собираются из реальных данных, ничего не выдумываем ----------
type Note = { id: string; icon: IconName; tone: string; title: string; text: string; to: Route }

function Notifications({ go, admin }: { go: (r: Route) => void; admin: boolean }) {
  const [today, setToday] = useState<Today | null>(null)
  const [budget, setBudget] = useState<AIBudget | null>(null)
  useEffect(() => {
    const load = () => {
      api.today().then(setToday).catch(() => {})
      api.aiBudget().then(setBudget).catch(() => {})
    }
    load()
    const t = setInterval(load, 60000)
    return () => clearInterval(t)
  }, [])
  const notes: Note[] = []
  if (budget?.exceeded) notes.push({ id: 'budget', icon: 'alert', tone: 'ni-bad', title: 'Бюджет на ИИ исчерпан', text: 'Новые резюме не анализируются до следующего месяца или увеличения бюджета.', to: { page: 'settings', section: 'ai' } })
  else if (budget?.warn) notes.push({ id: 'budget', icon: 'alert', tone: 'ni-warn', title: `Потрачено ${budget.percent}% бюджета на ИИ`, text: admin ? 'Бюджет и лимиты — в настройках ИИ.' : 'Если бюджет закончится, анализ остановится.', to: { page: 'settings', section: 'ai' } })
  if (budget && budget.user_daily_limit > 0 && budget.used_24h >= budget.user_daily_limit) notes.push({ id: 'limit', icon: 'alert', tone: 'ni-warn', title: 'Ваш лимит анализов на сутки исчерпан', text: `${budget.used_24h} из ${budget.user_daily_limit}. Новые станут доступны в течение 24 часов.`, to: { page: 'today' } })
  for (const v of today?.vacancies ?? []) {
    if (v.errors) notes.push({ id: `e${v.id}`, icon: 'alert', tone: 'ni-bad', title: `Ошибки анализа: ${v.errors}`, text: v.title, to: { page: 'vacancies', vacancyId: v.id, tab: 'overview' } })
    if (v.awaiting_decision) notes.push({ id: `w${v.id}`, icon: 'triage', tone: 'ni-acc', title: `Ждут решения: ${v.awaiting_decision} ${plural(v.awaiting_decision, 'кандидат', 'кандидата', 'кандидатов')}`, text: v.title, to: { page: 'vacancies', vacancyId: v.id } })
    if (v.new_24h) notes.push({ id: `n${v.id}`, icon: 'upload', tone: 'ni-info', title: `Новых резюме за сутки: ${v.new_24h}`, text: v.title, to: { page: 'vacancies', vacancyId: v.id } })
    if (v.stale) notes.push({ id: `s${v.id}`, icon: 'refresh', tone: 'ni-warn', title: `Анализ устарел: ${v.stale}`, text: `${v.title} · требования изменились`, to: { page: 'vacancies', vacancyId: v.id, tab: 'overview' } })
  }
  const urgent = notes.some((n) => n.tone === 'ni-bad' || n.tone === 'ni-warn' || n.tone === 'ni-acc')
  return (
    <MenuButton label={notes.length ? `Уведомления: ${notes.length}` : 'Уведомлений нет'} listClassName="notif"
      icon={<><Icon name="bell" />{urgent && <span className="badge-dot" aria-hidden="true" />}</>}>
      {(close) => <>
        <div className="notif-head"><b>Уведомления</b><span className="muted small">обновляются раз в минуту</span></div>
        {notes.length === 0 && <div className="panel-empty">Ничего не требует внимания.</div>}
        {notes.map((n) => (
          <button key={n.id} className="notif-item" role="menuitem" onClick={() => { close(); go(n.to) }}>
            <span className={`notif-ic ${n.tone}`}><Icon name={n.icon} /></span>
            <span className="stack-s" style={{ gap: 2, minWidth: 0 }}><b>{n.title}</b><span className="muted small">{n.text}</span></span>
          </button>
        ))}
      </>}
    </MenuButton>
  )
}

// ---------- Палитра команд ----------
type Cmd = { id: string; group: string; label: string; hint?: string; icon: IconName; run: () => void }

function CommandPalette({ user, vacancies, go, onNewVacancy, onChangePassword, onClose }: {
  user: User; vacancies: VacancySummary[]; go: (r: Route) => void; onNewVacancy: () => void; onChangePassword: () => void; onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [cands, setCands] = useState<CandidateListItem[] | null>(null)
  const [sel, setSel] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref, onClose)
  useEffect(() => { api.allCandidates().then(setCands).catch(() => setCands([])) }, [])
  const admin = user.role === 'admin'

  const all = useMemo<Cmd[]>(() => {
    const a: Cmd[] = [
      { id: 'new', group: 'Действия', label: 'Новая вакансия', icon: 'plus', run: onNewVacancy },
      { id: 'today', group: 'Действия', label: 'Сегодня', icon: 'home', run: () => go({ page: 'today' }) },
      { id: 'vac', group: 'Действия', label: 'Все вакансии', icon: 'brief', run: () => go({ page: 'vacancies' }) },
      { id: 'cand', group: 'Действия', label: 'Все кандидаты', icon: 'users', run: () => go({ page: 'candidates' }) },
      { id: 'rep', group: 'Действия', label: 'Отчёты', icon: 'chart', run: () => go({ page: 'reports' }) },
      { id: 'look', group: 'Действия', label: 'Внешний вид', hint: 'Настройки', icon: 'palette', run: () => go({ page: 'settings', section: 'appearance' }) },
    ]
    if (admin) a.push({ id: 'ai', group: 'Действия', label: 'ИИ и расходы', hint: 'Настройки', icon: 'chip', run: () => go({ page: 'settings', section: 'ai' }) })
    if (admin && !user.local_mode) a.push({ id: 'users', group: 'Действия', label: 'Пользователи', hint: 'Настройки', icon: 'org', run: () => go({ page: 'settings', section: 'users' }) })
    if (!user.local_mode) a.push({ id: 'pwd', group: 'Действия', label: 'Сменить пароль', icon: 'lock', run: onChangePassword })
    for (const v of vacancies) a.push({ id: 'v' + v.id, group: 'Вакансии', label: v.title, hint: `${v.candidates_total} ${plural(v.candidates_total, 'резюме', 'резюме', 'резюме')}`, icon: 'brief', run: () => go({ page: 'vacancies', vacancyId: v.id }) })
    for (const c of cands ?? []) a.push({ id: 'c' + c.id, group: 'Кандидаты', label: c.display_name, hint: c.vacancy_title, icon: 'user', run: () => go({ page: 'vacancies', vacancyId: c.vacancy_id, candidateId: c.id }) })
    return a
  }, [vacancies, cands, admin, user.local_mode, go, onNewVacancy, onChangePassword])

  const needle = q.trim().toLowerCase()
  const list = (needle
    ? all.filter((c) => c.label.toLowerCase().includes(needle) || (c.group === 'Кандидаты' && c.hint?.toLowerCase().includes(needle)))
    : all.filter((c) => c.group !== 'Кандидаты')).slice(0, 60)
  const cur = Math.min(sel, Math.max(0, list.length - 1))
  const run = (c: Cmd | undefined) => { if (!c) return; onClose(); c.run() }
  useEffect(() => { ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [cur])

  return (
    <div className="cmdk-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="cmdk" role="dialog" aria-modal="true" aria-label="Поиск и команды">
        <div className="cmdk-in">
          <Icon name="search" />
          <input data-autofocus value={q} placeholder="Вакансия, кандидат или действие" aria-label="Что найти"
            role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={list[cur] ? `cmd-${list[cur].id}` : undefined}
            onChange={(e) => { setQ(e.target.value); setSel(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel(Math.min(cur + 1, list.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(Math.max(cur - 1, 0)) }
              else if (e.key === 'Enter') { e.preventDefault(); run(list[cur]) }
            }} />
        </div>
        <ul className="cmdk-list" id="cmdk-list" role="listbox">
          {list.length === 0 && <li className="panel-empty">{cands === null && needle ? 'Ищу…' : 'Ничего не найдено.'}</li>}
          {list.map((c, i) => <li key={c.id} role="presentation">
            {(i === 0 || list[i - 1].group !== c.group) && <div className="cmdk-group" role="presentation">{c.group}</div>}
            <div id={`cmd-${c.id}`} className="cmdk-item" role="option" aria-selected={i === cur}
              onMouseMove={() => setSel(i)} onClick={() => run(c)}>
              <Icon name={c.icon} /><span>{c.label}</span>{c.hint && <span className="hint">{c.hint}</span>}
            </div>
          </li>)}
        </ul>
        <div className="cmdk-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> выбор</span><span><kbd>Enter</kbd> открыть</span><span><kbd>Esc</kbd> закрыть</span>
          {!needle && <span>кандидаты ищутся по имени</span>}</div>
      </div>
    </div>
  )
}

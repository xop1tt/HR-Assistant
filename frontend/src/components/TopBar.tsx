import { tr } from '../i18n'
import { keyed } from '../keys'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { AIBudget, CandidateListItem, Today, User, VacancySummary } from '../types'
import type { Route } from '../router'
import { candName, plural } from '../ui'
import { Icon, type IconName } from './Icon'
import { MenuButton, useDialogFocus } from './Overlay'
import { usePrefs } from './Appearance'
import { noop } from '../noop'

const SOURCE_URL = 'https://github.com/xop1tt/HR-Assistant'
export type Crumb = { label: string; to?: Route }

export const SOURCE_LINK = SOURCE_URL
export const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x.charAt(0).toUpperCase()).join('') || '?'

// Поиск и команды — по центру заголовка окна (TitleBar.tsx). Ctrl+K открывает его с любой страницы.
export function SearchBox({ user, vacancies, go, onNewVacancy, onChangePassword }: {
  user: User; vacancies: VacancySummary[]; go: (r: Route) => void; onNewVacancy: () => void; onChangePassword: () => void
}) {
  const [palette, setPalette] = useState(false)
  useEffect(() => {
    // code — физическая клавиша: сочетание одно и то же в русской, английской и любой другой раскладке.
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyK') { e.preventDefault(); setPalette((v) => !v) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <button className="search-btn" onClick={() => setPalette(true)} aria-label={tr('Поиск вакансий и кандидатов, Ctrl+K')}>
        <Icon name="search" /><span className="lbl">{tr('Поиск вакансий и кандидатов')}</span><kbd>Ctrl K</kbd>
      </button>
      {palette && <CommandPalette user={user} vacancies={vacancies} go={go} onNewVacancy={onNewVacancy} onChangePassword={onChangePassword} onClose={() => setPalette(false)} />}
    </>
  )
}

function CrumbItem({ crumb, last, go }: { crumb: Crumb; last: boolean; go: (r: Route) => void }) {
  const { to, label } = crumb
  if (to && !last) return <button onClick={() => go(to)}>{label}</button>
  return <span className="cur" aria-current={last ? 'page' : undefined}>{label}</span>
}

// Полоса над страницей: где я (хлебные крошки). Крошек нет — нет и полосы: разделу хватает своего заголовка.
export function TopBar({ crumbs, go }: { crumbs: Crumb[]; go: (r: Route) => void }) {
  if (!crumbs.length) return null
  return (
    <header className="topbar no-print">
      <nav className="crumbs" aria-label={tr('Вы здесь')}>
        <ol>
          {keyed(crumbs, (c) => c.label).map(({ key, item }) => <li key={key}><CrumbItem crumb={item} last={item === crumbs.at(-1)} go={go} /></li>)}
        </ol>
      </nav>
    </header>
  )
}

// ---------- Уведомления (колокольчик в заголовке окна): собираются из реальных данных, ничего не выдумываем ----------
type Note = { id: string; icon: IconName; tone: string; title: string; text: string; to: Route
  // Сколько всего (кандидатов, ошибок): просмотренное уведомление снова новое, только если стало больше.
  n: number }

export function Notifications({ go, admin }: { go: (r: Route) => void; admin: boolean }) {
  const [today, setToday] = useState<Today | null>(null)
  const [budget, setBudget] = useState<AIBudget | null>(null)
  useEffect(() => {
    const load = () => {
      api.today().then(setToday).catch(noop)
      api.aiBudget().then(setBudget).catch(noop)
    }
    load()
    const timer = setInterval(load, 60000)
    return () => clearInterval(timer)
  }, [])
  const notes: Note[] = []
  if (budget?.exceeded) notes.push({ id: 'budget-over', n: 1, icon: 'alert', tone: 'ni-bad', title: tr('Бюджет на ИИ исчерпан'), text: tr('Новые резюме не анализируются до следующего месяца или увеличения бюджета.'), to: { page: 'settings', section: 'ai-limits' } })
  else if (budget?.warn) notes.push({ id: 'budget', n: 1, icon: 'alert', tone: 'ni-warn', title: tr`Потрачено ${budget.percent}% бюджета на ИИ`, text: admin ? tr('Бюджет и лимиты — в настройках ИИ.') : tr('Если бюджет закончится, анализ остановится.'), to: { page: 'settings', section: 'ai-limits' } })
  if (budget && budget.user_daily_limit > 0 && budget.used_24h >= budget.user_daily_limit) notes.push({ id: 'limit', n: 1, icon: 'alert', tone: 'ni-warn', title: tr('Ваш лимит анализов на сутки исчерпан'), text: tr`${budget.used_24h} из ${budget.user_daily_limit}. Новые станут доступны в течение 24 часов.`, to: { page: 'today' } })
  if (admin && today?.access_requests) notes.push({ id: 'access', n: today.access_requests, icon: 'lock', tone: 'ni-warn', title: tr`Не могут войти: ${today.access_requests}`, text: tr('Сотрудники просят вернуть доступ.'), to: { page: 'settings', section: 'users' } })
  for (const v of today?.vacancies ?? []) {
    if (v.errors) notes.push({ id: `e${v.id}`, n: v.errors, icon: 'alert', tone: 'ni-bad', title: tr`Ошибки анализа: ${v.errors}`, text: v.title, to: { page: 'vacancies', vacancyId: v.id, tab: 'overview' } })
    if (v.awaiting_decision) notes.push({ id: `w${v.id}`, n: v.awaiting_decision, icon: 'triage', tone: 'ni-acc', title: tr`Ждут решения: ${v.awaiting_decision} ${plural(v.awaiting_decision, 'кандидат', 'кандидата', 'кандидатов')}`, text: v.title, to: { page: 'vacancies', vacancyId: v.id } })
    if (v.new_24h) notes.push({ id: `n${v.id}`, n: v.new_24h, icon: 'upload', tone: 'ni-info', title: tr`Новых резюме за сутки: ${v.new_24h}`, text: v.title, to: { page: 'vacancies', vacancyId: v.id } })
    if (v.stale) notes.push({ id: `s${v.id}`, n: v.stale, icon: 'refresh', tone: 'ni-warn', title: tr`Анализ устарел: ${v.stale}`, text: tr`${v.title} · требования изменились`, to: { page: 'vacancies', vacancyId: v.id, tab: 'overview' } })
  }
  const { prefs, ready, setUI } = usePrefs()
  const seen = prefs.ui.seen_notes ?? {}
  const fresh = ready && notes.some((n) => n.tone !== 'ni-info' && n.n > (seen[n.id] ?? 0))
  // Что решено или уменьшилось, забываем: если станет больше снова, это уже новое уведомление.
  const loaded = Boolean(today) && Boolean(budget) && ready
  useEffect(() => {
    if (!loaded) return
    const now = new Map(notes.map((n) => [n.id, n.n]))
    const next = Object.fromEntries(Object.entries(seen).filter(([id]) => now.has(id)).map(([id, n]) => [id, Math.min(n, now.get(id) ?? n)]))
    if (JSON.stringify(next) !== JSON.stringify(seen)) setUI({ seen_notes: next })
  }, [loaded, today, budget]) // eslint-disable-line react-hooks/exhaustive-deps
  const markSeen = () => { if (fresh) setUI({ seen_notes: Object.fromEntries(notes.map((n) => [n.id, n.n])) }) }
  return (
    <MenuButton label={notes.length ? tr`Уведомления: ${notes.length}` : tr('Уведомлений нет')} listClassName="notif"
      icon={<><Icon name="bell" />{fresh && <span className="badge-dot" aria-hidden="true" />}</>}>
      {(close) => <>
        <div className="notif-head"><b>{tr('Уведомления')}</b><SeenMark fresh={fresh} onSeen={markSeen} /></div>
        {notes.length === 0 && <div className="panel-empty">{tr('Ничего не требует внимания.')}</div>}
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

/** Список открыт — уведомления просмотрены (в том числе пришедшие, пока он открыт). */
function SeenMark({ fresh, onSeen }: { fresh: boolean; onSeen: () => void }) {
  useEffect(() => { if (fresh) onSeen() }) // без зависимостей: проверка дешёвая, а список может обновиться
  return null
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
    const list: Cmd[] = [
      { id: 'new', group: tr('Действия'), label: tr('Новая вакансия'), icon: 'plus', run: onNewVacancy },
      { id: 'today', group: tr('Действия'), label: tr('Сегодня'), icon: 'home', run: () => go({ page: 'today' }) },
      { id: 'vac', group: tr('Действия'), label: tr('Все вакансии'), icon: 'brief', run: () => go({ page: 'vacancies' }) },
      { id: 'cand', group: tr('Действия'), label: tr('Все кандидаты'), icon: 'users', run: () => go({ page: 'candidates' }) },
      { id: 'rep', group: tr('Действия'), label: tr('Отчёты'), icon: 'chart', run: () => go({ page: 'reports' }) },
      { id: 'look', group: tr('Действия'), label: tr('Внешний вид'), hint: tr('Настройки'), icon: 'palette', run: () => go({ page: 'settings', section: 'appearance' }) },
      { id: 'help', group: tr('Действия'), label: tr('Помощь'), hint: tr('Настройки'), icon: 'help', run: () => go({ page: 'settings', section: 'help' }) },
    ]
    if (admin) list.push({ id: 'ai', group: tr('Действия'), label: tr('ИИ: провайдеры и модели'), hint: tr('Настройки'), icon: 'chip', run: () => go({ page: 'settings', section: 'ai' }) },
      { id: 'ai-limits', group: tr('Действия'), label: tr('ИИ: бюджеты и лимиты'), hint: tr('Настройки'), icon: 'wallet', run: () => go({ page: 'settings', section: 'ai-limits' }) })
    if (admin && !user.local_mode) list.push({ id: 'users', group: tr('Действия'), label: tr('Пользователи'), hint: tr('Настройки'), icon: 'org', run: () => go({ page: 'settings', section: 'users' }) })
    if (!user.local_mode) list.push({ id: 'pwd', group: tr('Действия'), label: tr('Сменить пароль'), icon: 'lock', run: onChangePassword })
    for (const v of vacancies) list.push({ id: `v${v.id}`, group: tr('Вакансии'), label: v.title, hint: `${v.candidates_total} ${plural(v.candidates_total, 'резюме', 'резюме', 'резюме')}`, icon: 'brief', run: () => go({ page: 'vacancies', vacancyId: v.id }) })
    for (const c of cands ?? []) list.push({ id: `c${c.id}`, group: tr('Кандидаты'), label: candName(c), hint: c.vacancy_title, icon: 'user', run: () => go({ page: 'vacancies', vacancyId: c.vacancy_id, candidateId: c.id }) })
    return list
  }, [vacancies, cands, admin, user.local_mode, go, onNewVacancy, onChangePassword])

  const needle = q.trim().toLowerCase()
  const list = (needle
    ? all.filter((c) => c.label.toLowerCase().includes(needle) || (c.group === tr('Кандидаты') && c.hint?.toLowerCase().includes(needle)))
    : all.filter((c) => c.group !== tr('Кандидаты'))).slice(0, 60)
  const cur = Math.min(sel, Math.max(0, list.length - 1))
  const run = (c: Cmd | undefined) => { if (!c) return; onClose(); c.run() }
  useEffect(() => { ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [cur])

  return (
    <div className="cmdk-layer" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="cmdk" role="dialog" aria-modal="true" aria-label={tr('Поиск и команды')}>
        <div className="cmdk-in">
          <Icon name="search" />
          <input data-autofocus value={q} placeholder={tr('Вакансия, кандидат или действие')} aria-label={tr('Что найти')}
            role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={list[cur] ? `cmd-${list[cur].id}` : undefined}
            onChange={(e) => { setQ(e.target.value); setSel(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel(Math.min(cur + 1, list.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(Math.max(cur - 1, 0)) }
              else if (e.key === 'Enter') { e.preventDefault(); run(list[cur]) }
            }} />
        </div>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- список результатов поиска, пункты с role="option" внутри */}
        <ul className="cmdk-list" id="cmdk-list" role="listbox">
          {list.length === 0 && <li className="panel-empty">{cands === null && needle ? tr('Ищу…') : tr('Ничего не найдено.')}</li>}
          {list.map((c, i) => <li key={c.id} role="presentation">
            {(i === 0 || list[i - 1]?.group !== c.group) && <div className="cmdk-group" role="presentation">{c.group}</div>}
            <div id={`cmd-${c.id}`} className="cmdk-item" role="option" tabIndex={-1} aria-selected={i === cur}
              onMouseMove={() => setSel(i)} onClick={() => run(c)}>
              <Icon name={c.icon} /><span>{c.label}</span>{c.hint && <span className="hint">{c.hint}</span>}
            </div>
          </li>)}
        </ul>
        <CommandHints searching={Boolean(needle)} />
      </div>
    </div>
  )
}

function CommandHints({ searching }: { searching: boolean }) {
  return (
    <div className="cmdk-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> {tr('выбор')}</span><span><kbd>Enter</kbd> {tr('открыть')}</span><span><kbd>Esc</kbd> {tr('закрыть')}</span>
      {!searching && <span>{tr('кандидаты ищутся по имени')}</span>}</div>
  )
}

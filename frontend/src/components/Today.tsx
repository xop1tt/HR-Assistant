import { inBackground } from '../inBackground'
import { tr } from '../i18n'
import { TableHead } from './TableHead'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Today as TodayData, User, VacancySummary } from '../types'
import type { Route } from '../router'
import { plural } from '../ui'
import { Icon } from './Icon'
import { BudgetNotice } from './AISettings'

const greet = () => { const hour = new Date().getHours(); return hour < 5 ? tr('Доброй ночи') : hour < 12 ? tr('Доброе утро') : hour < 18 ? tr('Добрый день') : tr('Добрый вечер') }

// «Сегодня»: что ждёт рекрутера по всем вакансиям. Все цифры — из /api/today и списка вакансий.
export function TodayPage({ user, vacancies, go, onNew }: { user: User; vacancies: VacancySummary[]; go: (r: Route) => void; onNew: () => void }) {
  const [data, setData] = useState<TodayData | null>(null)
  useEffect(() => {
    const load = () => api.today().then(setData).catch(() => setData(null))
    inBackground(load())
    const timer = setInterval(load, 30000)
    return () => clearInterval(timer)
  }, [])
  const name = (user.name || '').split(' ')[0]
  const sum = (k: 'awaiting_decision' | 'new_24h' | 'in_progress' | 'errors') => (data?.vacancies ?? []).reduce((a, v) => a + v[k], 0)
  const rows = (data?.vacancies ?? []).filter((v) => v.awaiting_decision || v.new_24h || v.in_progress || v.errors || v.stale)
  const firstWaiting = data?.vacancies.find((v) => v.awaiting_decision)

  if (!vacancies.length) {
    return (
      <div className="page" style={{ maxWidth: 760 }}>
        <div className="page-title"><div><h1>{greet()}{name ? `, ${name}` : ''}</h1><div className="sub">{tr('Начните с вакансии')}</div></div></div>
        <div className="panel-card body stack-s" style={{ padding: 22, alignItems: 'flex-start' }}>
          <p style={{ margin: 0 }}>{tr('Вставьте текст вакансии: ИИ выделит обязательные и желательные требования, вы их проверите и загрузите резюме.')}</p>
          <button className="btn primary" onClick={onNew}><Icon name="plus" />{tr('Новая вакансия')}</button>
        </div>
      </div>
    )
  }

  const waiting = sum('awaiting_decision')
  return (
    <div className="page">
      <div className="page-title">
        <div><h1>{greet()}{name ? `, ${name}` : ''}</h1>
          <div className="sub">{waiting
            ? tr`Ждут решения ${waiting} ${plural(waiting, 'кандидат', 'кандидата', 'кандидатов')}`
            : data ? tr('Все проанализированные кандидаты разобраны') : tr('Загрузка…')}</div></div>
        <div className="page-actions">
          <button className="btn" onClick={onNew}><Icon name="plus" />{tr('Новая вакансия')}</button>
          {firstWaiting && <button className="btn primary" onClick={() => go({ page: 'triage', vacancyId: firstWaiting.id })}><Icon name="triage" />{tr`Разобрать «${firstWaiting.title}»`}</button>}
        </div>
      </div>
      <BudgetNotice admin={user.role === 'admin'} go={go} />
      <div className="kpi-grid">
        <div className="kpi"><span className="l">{tr('Ждут вашего решения')}</span><span className="v">{data ? waiting : '—'}</span><span className="d">{tr('проанализированы, решения нет')}</span></div>
        <div className="kpi"><span className="l">{tr('Новых резюме за сутки')}</span><span className="v">{data ? sum('new_24h') : '—'}</span><span className="d">{tr('по всем вакансиям')}</span></div>
        <div className="kpi"><span className="l">{tr('В обработке')}</span><span className="v">{data ? sum('in_progress') : '—'}</span><span className="d">{data && sum('errors') ? <span className="tag-bad-fg">{tr`ошибок: ${sum('errors')}`}</span> : tr('очередь анализа')}</span></div>
        <div className="kpi"><span className="l">{tr('Ваших решений за сутки')}</span><span className="v">{data ? data.decided_by_me_24h : '—'}</span><span className="d">{tr('интервью, резерв, отказ')}</span></div>
      </div>
      <div className="grid-2">
        <Attention rows={rows} go={go} />
        <VacancyList vacancies={vacancies} go={go} />
      </div>
    </div>
  )
}

function Attention({ rows, go }: { rows: TodayData['vacancies']; go: (r: Route) => void }) {
  return (
    <section className="panel-card" aria-labelledby="t-att">
      <header><h2 id="t-att">{tr('Что требует внимания')}<Info about={tr('Что требует внимания')} text={HELP.attention} /></h2><span className="muted small">{rows.length} {plural(rows.length, 'вакансия', 'вакансии', 'вакансий')}</span></header>
      {rows.length === 0 ? <div className="panel-empty">{tr('Новых резюме, ошибок и кандидатов без решения нет.')}</div> : (
        <div className="dtable-wrap"><table className="dtable wrap-head">
          <TableHead><th>{tr('Вакансия')}</th><th className="num">{tr('Ждут решения')}</th><th className="num">{tr('Новые за сутки')}</th><th>{tr('Состояние')}</th><th className="act" /></TableHead>
          <tbody>{rows.map((v) => (
            <tr key={v.id} onClick={() => go({ page: 'vacancies', vacancyId: v.id })}>
              <td className="name">{v.title}</td>
              <td className="num">{v.awaiting_decision || <span className="faint">0</span>}</td>
              <td className="num">{v.new_24h || <span className="faint">0</span>}</td>
              <td><span className="row" style={{ gap: 6 }}>
                {v.in_progress > 0 && <span className="badge bd-info">{tr`в обработке ${v.in_progress}`}</span>}
                {v.errors > 0 && <span className="badge bd-bad">{tr`ошибок ${v.errors}`}</span>}
                {v.stale > 0 && <span className="badge bd-mid">{tr`устарел ${v.stale}`}</span>}
                {!v.in_progress && !v.errors && !v.stale && <span className="muted">{tr('готово')}</span>}
              </span></td>
              <td className="act">{v.awaiting_decision > 0 &&
                <button className="btn sm" onClick={(e) => { e.stopPropagation(); go({ page: 'triage', vacancyId: v.id }) }}>{tr('Разобрать')}</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  )
}

function VacancyList({ vacancies, go }: { vacancies: VacancySummary[]; go: (r: Route) => void }) {
  return (
    <section className="panel-card" aria-labelledby="t-vac">
      <header><h2 id="t-vac">{tr('Вакансии')}</h2><button className="btn sm ghost" onClick={() => go({ page: 'vacancies' })}>{tr('Все')}</button></header>
      <ul className="list" style={{ padding: 6 }}>
        {vacancies.slice(0, 8).map((v) => {
          const pct = v.candidates_total ? Math.round(v.candidates_done / v.candidates_total * 100) : 0
          return <li key={v.id}><button className="item" onClick={() => go({ page: 'vacancies', vacancyId: v.id })}>
            <span className="row between" style={{ flexWrap: 'nowrap' }}><span className="b">{v.title}</span><span className="muted small nowrap">{v.candidates_total} {plural(v.candidates_total, 'резюме', 'резюме', 'резюме')}</span></span>
            <div className="bar" aria-hidden="true"><div style={{ width: `${pct}%` }} /></div>
            <span className="muted small">{tr`проанализировано ${v.candidates_done} · рекомендовано ${v.candidates_good}`}</span>
          </button></li>
        })}
      </ul>
    </section>
  )
}

import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Today as TodayData, User, VacancySummary } from '../types'
import type { Route } from '../router'
import { plural } from '../ui'
import { Icon } from './Icon'
import { BudgetNotice } from './AISettings'

const greet = () => { const h = new Date().getHours(); return h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер' }

// «Сегодня»: что ждёт рекрутера по всем вакансиям. Все цифры — из /api/today и списка вакансий.
export function TodayPage({ user, vacancies, go, onNew }: { user: User; vacancies: VacancySummary[]; go: (r: Route) => void; onNew: () => void }) {
  const [data, setData] = useState<TodayData | null>(null)
  useEffect(() => {
    const load = () => api.today().then(setData).catch(() => setData(null))
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [])
  const name = (user.name || '').split(' ')[0]
  const sum = (k: 'awaiting_decision' | 'new_24h' | 'in_progress' | 'errors') => (data?.vacancies ?? []).reduce((a, v) => a + v[k], 0)
  const rows = (data?.vacancies ?? []).filter((v) => v.awaiting_decision || v.new_24h || v.in_progress || v.errors || v.stale)
  const firstWaiting = data?.vacancies.find((v) => v.awaiting_decision)

  if (!vacancies.length) {
    return (
      <div className="page" style={{ maxWidth: 760 }}>
        <div className="page-title"><div><h1>{greet()}{name ? `, ${name}` : ''}</h1><div className="sub">Начните с вакансии</div></div></div>
        <div className="panel-card body stack-s" style={{ padding: 22, alignItems: 'flex-start' }}>
          <p style={{ margin: 0 }}>Вставьте текст вакансии: ИИ выделит обязательные и желательные требования, вы их проверите и загрузите резюме.</p>
          <button className="btn primary" onClick={onNew}><Icon name="plus" />Новая вакансия</button>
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
            ? `Ждут решения ${waiting} ${plural(waiting, 'кандидат', 'кандидата', 'кандидатов')}`
            : data ? 'Все проанализированные кандидаты разобраны' : 'Загрузка…'}</div></div>
        <div className="page-actions">
          <button className="btn" onClick={onNew}><Icon name="plus" />Новая вакансия</button>
          {firstWaiting && <button className="btn primary" onClick={() => go({ page: 'triage', vacancyId: firstWaiting.id })}><Icon name="triage" />Разобрать «{firstWaiting.title}»</button>}
        </div>
      </div>
      <BudgetNotice admin={user.role === 'admin'} onOpen={() => go({ page: 'settings', section: 'ai' })} />
      <div className="kpi-grid">
        <div className="kpi"><span className="l">Ждут вашего решения</span><span className="v">{data ? waiting : '—'}</span><span className="d">проанализированы, решения нет</span></div>
        <div className="kpi"><span className="l">Новых резюме за сутки</span><span className="v">{data ? sum('new_24h') : '—'}</span><span className="d">по всем вакансиям</span></div>
        <div className="kpi"><span className="l">В обработке</span><span className="v">{data ? sum('in_progress') : '—'}</span><span className="d">{data && sum('errors') ? <span className="tag-bad-fg">ошибок: {sum('errors')}</span> : 'очередь анализа'}</span></div>
        <div className="kpi"><span className="l">Ваших решений за сутки</span><span className="v">{data ? data.decided_by_me_24h : '—'}</span><span className="d">интервью, резерв, отказ</span></div>
      </div>
      <div className="grid-2">
        <section className="panel-card" aria-labelledby="t-att">
          <header><h2 id="t-att">Что требует внимания</h2><span className="muted small">{rows.length} {plural(rows.length, 'вакансия', 'вакансии', 'вакансий')}</span></header>
          {rows.length === 0 ? <div className="panel-empty">Новых резюме, ошибок и кандидатов без решения нет.</div> : (
            <div className="dtable-wrap"><table className="dtable wrap-head">
              <thead><tr><th>Вакансия</th><th className="num">Ждут решения</th><th className="num">Новые за сутки</th><th>Состояние</th><th className="act" /></tr></thead>
              <tbody>{rows.map((v) => (
                <tr key={v.id} onClick={() => go({ page: 'vacancies', vacancyId: v.id })}>
                  <td className="name">{v.title}</td>
                  <td className="num">{v.awaiting_decision || <span className="faint">0</span>}</td>
                  <td className="num">{v.new_24h || <span className="faint">0</span>}</td>
                  <td><span className="row" style={{ gap: 6 }}>
                    {v.in_progress > 0 && <span className="badge bd-info">в обработке {v.in_progress}</span>}
                    {v.errors > 0 && <span className="badge bd-bad">ошибок {v.errors}</span>}
                    {v.stale > 0 && <span className="badge bd-mid">устарел {v.stale}</span>}
                    {!v.in_progress && !v.errors && !v.stale && <span className="muted">готово</span>}
                  </span></td>
                  <td className="act">{v.awaiting_decision > 0 &&
                    <button className="btn sm" onClick={(e) => { e.stopPropagation(); go({ page: 'triage', vacancyId: v.id }) }}>Разобрать</button>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
        <section className="panel-card" aria-labelledby="t-vac">
          <header><h2 id="t-vac">Вакансии</h2><button className="btn sm ghost" onClick={() => go({ page: 'vacancies' })}>Все</button></header>
          <ul className="list" style={{ padding: 6 }}>
            {vacancies.slice(0, 8).map((v) => {
              const pct = v.candidates_total ? Math.round(v.candidates_done / v.candidates_total * 100) : 0
              return <li key={v.id}><button className="item" onClick={() => go({ page: 'vacancies', vacancyId: v.id })}>
                <span className="row between" style={{ flexWrap: 'nowrap' }}><span className="b">{v.title}</span><span className="muted small nowrap">{v.candidates_total} {plural(v.candidates_total, 'резюме', 'резюме', 'резюме')}</span></span>
                <div className="bar" aria-hidden="true"><div style={{ width: `${pct}%` }} /></div>
                <span className="muted small">проанализировано {v.candidates_done} · рекомендовано {v.candidates_good}</span>
              </button></li>
            })}
          </ul>
        </section>
      </div>
    </div>
  )
}

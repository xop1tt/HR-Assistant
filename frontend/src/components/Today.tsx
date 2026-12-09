import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Today as TodayData } from '../types'
import { plural } from '../ui'
import { Icon } from './Icon'

// «Сегодня»: что ждёт рекрутера по всем вакансиям — решения, новые резюме, ошибки, устаревшие анализы.
export function Today({ onOpen, onTriage }: { onOpen: (id: string) => void; onTriage: (id: string) => void }) {
  const [data, setData] = useState<TodayData | null>(null)
  useEffect(() => { api.today().then(setData).catch(() => setData(null)) }, [])
  if (!data) return null
  const rows = data.vacancies.filter((v) => v.awaiting_decision || v.new_24h || v.in_progress || v.errors || v.stale)
  const waiting = data.vacancies.reduce((a, v) => a + v.awaiting_decision, 0)
  const withWaiting = data.vacancies.filter((v) => v.awaiting_decision).length

  return (
    <section className="today stack-s" aria-labelledby="today-h">
      <div className="row between">
        <h2 id="today-h">Сегодня</h2>
        <span className="muted small">Ваших решений за сутки: {data.decided_by_me_24h}</span>
      </div>
      <p className="today-lead">
        {waiting
          ? <>Ждут решения <b>{waiting}</b> {plural(waiting, 'кандидат', 'кандидата', 'кандидатов')} в {withWaiting} {plural(withWaiting, 'вакансии', 'вакансиях', 'вакансиях')}.</>
          : 'Все проанализированные кандидаты разобраны.'}
      </p>
      {rows.length > 0 && <ul className="today-list">
        {rows.map((v) => (
          <li key={v.id} className="today-row">
            <button className="btn-link b today-title" onClick={() => onOpen(v.id)}>{v.title}</button>
            <div className="today-facts small">
              {v.awaiting_decision > 0 && <span>ждут решения: <b>{v.awaiting_decision}</b></span>}
              {v.new_24h > 0 && <span>новых за сутки: {v.new_24h}</span>}
              {v.in_progress > 0 && <span className="muted">в обработке: {v.in_progress}</span>}
              {v.errors > 0 && <span className="tag-bad-fg">ошибок: {v.errors}</span>}
              {v.stale > 0 && <span className="tag-mid-fg">анализ устарел: {v.stale}</span>}
            </div>
            {v.awaiting_decision > 0 && <button className="btn" onClick={() => onTriage(v.id)}><span className="row"><Icon name="triage" />Разобрать</span></button>}
          </li>
        ))}
      </ul>}
    </section>
  )
}

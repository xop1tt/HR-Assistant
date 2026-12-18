import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Today, VacancySummary } from '../types'
import type { Route } from '../router'
import { plural } from '../ui'
import { Icon } from './Icon'
import { MenuButton } from './Overlay'

// Список вакансий таблицей: поиск, ключевые цифры, действия в меню строки.
export function VacanciesPage({ vacancies, admin, go, onNew, onDuplicate, onDelete }: {
  vacancies: VacancySummary[]; admin: boolean; go: (r: Route) => void; onNew: () => void
  onDuplicate: (id: string) => void; onDelete: (v: VacancySummary) => void
}) {
  const [q, setQ] = useState('')
  const [today, setToday] = useState<Today | null>(null)
  useEffect(() => { api.today().then(setToday).catch(() => {}) }, [vacancies])
  const waiting = new Map(today?.vacancies.map((v) => [v.id, v.awaiting_decision]) ?? [])
  const list = vacancies.filter((v) => v.title.toLowerCase().includes(q.trim().toLowerCase()))
  const total = vacancies.reduce((a, v) => a + v.candidates_total, 0)
  return (
    <div className="page">
      <div className="page-title">
        <div><h1>Вакансии</h1><div className="sub">{vacancies.length} {plural(vacancies.length, 'вакансия', 'вакансии', 'вакансий')} · {total} {plural(total, 'резюме', 'резюме', 'резюме')}</div></div>
        <div className="page-actions"><button className="btn primary" onClick={onNew}><Icon name="plus" />Новая вакансия</button></div>
      </div>
      {vacancies.length === 0 ? (
        <div className="panel-card body stack-s" style={{ padding: 22, alignItems: 'flex-start' }}>
          <h2 style={{ fontSize: 16 }}>Пока нет вакансий</h2>
          <p className="muted" style={{ margin: 0 }}>Вставьте текст вакансии: ИИ выделит требования, вы их проверите и загрузите резюме.</p>
          <button className="btn primary" onClick={onNew}><Icon name="plus" />Новая вакансия</button>
        </div>
      ) : <>
        <div className="toolbar" role="search">
          <input type="search" placeholder="Название вакансии" aria-label="Поиск вакансии" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && <span className="muted small">Показано {list.length} из {vacancies.length}</span>}
        </div>
        <div className="dtable-wrap">
          <table className="dtable">
            <thead><tr><th>Вакансия</th><th className="num">Резюме</th><th>Проанализировано</th><th className="num">Рекомендовано ИИ</th><th className="num">Ждут решения</th><th>Создана</th><th className="act"><span className="sr-only">Действия</span></th></tr></thead>
            <tbody>
              {list.map((v) => {
                const pct = v.candidates_total ? Math.round(v.candidates_done / v.candidates_total * 100) : 0
                const w = waiting.get(v.id) ?? 0
                return (
                  <tr key={v.id} onClick={() => go({ page: 'vacancies', vacancyId: v.id })}>
                    <td><button className="btn-link name" style={{ padding: 0, color: 'var(--ink)' }} onClick={(e) => { e.stopPropagation(); go({ page: 'vacancies', vacancyId: v.id }) }}>{v.title}</button></td>
                    <td className="num">{v.candidates_total}</td>
                    <td><span className="scorecell"><span className="bar" aria-hidden="true"><div style={{ width: `${pct}%` }} /></span><span className="muted">{v.candidates_done} из {v.candidates_total}</span></span></td>
                    <td className="num">{v.candidates_good}</td>
                    <td className="num">{w ? <span className="badge bd-acc">{w}</span> : <span className="faint">0</span>}</td>
                    <td className="nowrap muted">{new Date(v.created_at).toLocaleDateString('ru-RU')}</td>
                    <td className="act">
                      <MenuButton floating label={`Действия: ${v.title}`}>
                        {(close) => <>
                          <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'vacancies', vacancyId: v.id }) }}><Icon name="users" />Кандидаты</button>
                          <button className="menu-item" role="menuitem" onClick={() => { close(); go({ page: 'vacancies', vacancyId: v.id, tab: 'overview' }) }}><Icon name="brief" />Обзор и требования</button>
                          <button className="menu-item" role="menuitem" disabled={!w} onClick={() => { close(); go({ page: 'triage', vacancyId: v.id }) }}><Icon name="triage" />Разбор по одному</button>
                          <button className="menu-item" role="menuitem" disabled={!v.candidates_total} onClick={() => { close(); go({ page: 'compare', vacancyId: v.id }) }}><Icon name="cols" />Матрица</button>
                          <div className="menu-sep" />
                          <button className="menu-item" role="menuitem" onClick={() => { close(); onDuplicate(v.id) }}><Icon name="copy" />Создать копию</button>
                          {admin && <button className="menu-item danger" role="menuitem" onClick={() => { close(); onDelete(v) }}><Icon name="trash" />Удалить…</button>}
                        </>}
                      </MenuButton>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </>}
    </div>
  )
}

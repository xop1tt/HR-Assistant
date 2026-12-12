import { useEffect, useState } from 'react'
import { api } from '../api'
import { applyFilters, DEFAULT_FILTERS, type Filters } from '../listing'
import type { CandidateListItem, VacancySummary } from '../types'
import type { Route } from '../router'
import { plural } from '../ui'
import { DEC_BADGE, inSeg, REC_BADGE, ScoreCell, type Seg } from './CandidateTable'
import { SourceBadge } from './ResumeSources'

const SEGS: { id: Seg; label: string }[] = [
  { id: 'all', label: 'Все' }, { id: 'good', label: 'Сильные' }, { id: 'mid', label: 'Под вопросом' }, { id: 'bad', label: 'Не проходят' }, { id: 'decided', label: 'С решением' },
]

// Все кандидаты организации по всем вакансиям: поиск человека, когда не помнишь вакансию.
export function CandidatesPage({ vacancies, go }: { vacancies: VacancySummary[]; go: (r: Route) => void }) {
  const [list, setList] = useState<CandidateListItem[] | null>(null)
  const [error, setError] = useState('')
  const [f, setF] = useState<Filters>({ ...DEFAULT_FILTERS, sort: 'date' })
  const [vid, setVid] = useState('')
  const [seg, setSeg] = useState<Seg>('all')
  useEffect(() => { api.allCandidates().then(setList).catch((e) => setError((e as Error).message)) }, [vacancies])
  const base = (list ?? []).filter((c) => !vid || c.vacancy_id === vid)
  const filtered = applyFilters(base, f) as CandidateListItem[]
  const rows = filtered.filter((c) => inSeg(c, seg))
  return (
    <div className="page">
      <div className="page-title">
        <div><h1>Кандидаты</h1><div className="sub">{list ? `${list.length} ${plural(list.length, 'кандидат', 'кандидата', 'кандидатов')} во всех вакансиях` : 'Загрузка…'}</div></div>
      </div>
      {error && <p className="error-box" role="alert">{error}</p>}
      <div className="toolbar" role="search">
        <div className="segmented" role="radiogroup" aria-label="Группа">
          {SEGS.map((s) => <button key={s.id} role="radio" aria-checked={seg === s.id} className={seg === s.id ? 'on' : ''} onClick={() => setSeg(s.id)}>
            {s.label}<em>{filtered.filter((c) => inSeg(c, s.id)).length}</em></button>)}
        </div>
        <span className="sp" />
        <input type="search" placeholder="Имя или файл" aria-label="Поиск кандидата" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select aria-label="Вакансия" value={vid} onChange={(e) => setVid(e.target.value)}>
          <option value="">Все вакансии</option>
          {vacancies.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
        </select>
        <select aria-label="Решение" value={f.decision} onChange={(e) => setF({ ...f, decision: e.target.value as Filters['decision'] })}>
          <option value="all">Решение: любое</option><option value="none">Без решения</option>
          <option value="invite">Интервью</option><option value="reserve">Резерв</option><option value="reject">Отказ</option>
        </select>
        <select aria-label="Сортировка" value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value as Filters['sort'] })}>
          <option value="date">Сначала новые</option><option value="score">Сначала высокий балл</option><option value="name">По имени</option>
        </select>
      </div>
      {list && (rows.length === 0 ? <div className="panel-card panel-empty">{list.length ? 'Никто не подходит под выбранные условия.' : 'Резюме ещё не загружены.'}</div> : (
        <div className="dtable-wrap">
          <table className="dtable">
            <thead><tr><th>Кандидат</th><th>Вакансия</th><th>Совпадение</th><th>Вывод ИИ</th><th>Решение</th><th>Загружено</th></tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.id} onClick={() => go({ page: 'vacancies', vacancyId: c.vacancy_id, candidateId: c.id })}>
                <td><button className="btn-link name" style={{ padding: 0, color: 'var(--ink)' }} onClick={(e) => { e.stopPropagation(); go({ page: 'vacancies', vacancyId: c.vacancy_id, candidateId: c.id }) }}>{c.display_name}</button>
                  <div className="file">{c.source && c.source !== 'upload' ? <SourceBadge c={c} /> : c.file_name}</div></td>
                <td>{c.vacancy_title}</td>
                <td><ScoreCell c={c} /></td>
                <td>{c.status === 'done' && c.recommendation ? <span className={`badge ${REC_BADGE[c.recommendation][0]}`}><i />{REC_BADGE[c.recommendation][1]}</span> : <span className="faint">—</span>}</td>
                <td>{c.decision ? <span className={`badge ${DEC_BADGE[c.decision][0]}`}>{DEC_BADGE[c.decision][1]}</span> : <span className="muted">нет</span>}</td>
                <td className="nowrap muted">{new Date(c.created_at).toLocaleDateString('ru-RU')}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
    </div>
  )
}

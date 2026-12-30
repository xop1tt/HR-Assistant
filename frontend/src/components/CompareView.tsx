import { tr } from '../i18n'
import { keyed } from '../keys'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { CandidateDetail, Requirement, Status } from '../types'
import { candName, DECISION, REC, STATUS_LABEL, StatusIcon } from '../ui'
import { Icon } from './Icon'

const STATUS_CLS: Record<Exclude<Status, 'pending'>, string> = { yes: 'g-yes', claimed: 'g-cl', no: 'g-no', unknown: 'g-unk' }

// Сравнение 2–5 кандидатов рядом по одним и тем же требованиям вакансии.
export function CompareView({ ids, requirements, vacancyTitle, xlsxUrl, onOpen, onRemove, onBack }: {
  ids: string[]; requirements: Requirement[]; vacancyTitle: string; xlsxUrl: string
  onOpen: (id: string) => void; onRemove: (id: string) => void; onBack: () => void
}) {
  const [cands, setCands] = useState<CandidateDetail[] | null>(null)
  const [error, setError] = useState('')
  const [diffOnly, setDiffOnly] = useState(false)
  const key = ids.join(',')
  useEffect(() => {
    let alive = true
    setError('')
    Promise.all(key.split(',').map((id) => api.candidate(id)))
      .then((list) => { if (alive) setCands(list) })
      .catch((e) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [key])

  if (error) return <div className="error-box">{error}</div>
  if (!cands) return <div className="empty">{tr('Загрузка…')}</div>

  const status = (c: CandidateDetail, rid: string) =>
    c.analysis?.result.requirements.find((x) => x.requirement_id === rid)
  const rows = requirements.map((r, i) => {
    const checks = cands.map((c) => status(c, r.id))
    const same = new Set(checks.map((x) => x?.status ?? 'pending')).size === 1
    return { r, n: i + 1, checks, same }
  })
  const shown = rows.filter((x) => !diffOnly || !x.same)
  const hidden = rows.length - shown.length
  // Одинаковые колонки во всех строках: общая минимальная ширина, дальше доли.
  const grid = { gridTemplateColumns: `1.1fr repeat(${cands.length}, 1fr)`, minWidth: 200 + cands.length * 190 }

  return (
    <div className="cmp">
      <div className="row between no-print">
        <button className="back" onClick={onBack}>{tr('← Матрица всех кандидатов')}</button>
        <div className="row">
          <label className="switch small"><input type="checkbox" checked={diffOnly} onChange={(e) => setDiffOnly(e.target.checked)} /> {tr('Только различия')}</label>
          <button className="btn" onClick={() => window.print()}>{tr('Печать или PDF')}</button>
          <a className="btn" href={xlsxUrl}><Icon name="download" />Excel</a>
        </div>
      </div>
      <div>
        <h1 className="cmp-title">{tr('Сравнение кандидатов')}<Info about={tr('Сравнение кандидатов')} text={HELP.compare} /></h1>
        <p className="muted small">{vacancyTitle}</p>
      </div>

      <div className="cmp-grid" role="table" aria-label={tr('Сравнение кандидатов')}>
        <div className="cmp-row cmp-head" role="row" style={grid}>
          <div role="columnheader" className="muted small">{tr('Требование')}</div>
          {cands.map((c) => {
            const analysis = c.analysis
            return (
              <div key={c.id} role="columnheader" className="cmp-cand">
                <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                  <button className="btn-link b" style={{ padding: 0 }} onClick={() => onOpen(c.id)}>{candName(c)}</button>
                  <button className="icon-btn sm no-print" aria-label={tr`Убрать из сравнения: ${candName(c)}`} title={tr('Убрать из сравнения')} onClick={() => onRemove(c.id)}>×</button>
                </div>
                <div className="cmp-score">{analysis ? analysis.score : '…'}</div>
                {analysis && <div className={`small b ${REC[analysis.recommendation].cls}-fg`}>{tr`ИИ: ${REC[analysis.recommendation].label}`}</div>}
                <div className="small muted">{c.decision ? tr`Решение: ${DECISION[c.decision]}` : tr('Решение не принято')}</div>
                {c.stale && <div className="small tag-mid-fg">{tr('Анализ устарел')}</div>}
              </div>
            )
          })}
        </div>

        {(['must', 'nice'] as const).map((k) => {
          const list = shown.filter((x) => x.r.kind === k)
          if (!list.length) return null
          return (
            <div key={k} role="rowgroup">
              <div className="cmp-sec" role="row"><span role="cell">{k === 'must' ? tr('Обязательные требования') : tr('Желательные требования')}</span></div>
              {list.map(({ r, n, checks, same }) => (
                <div key={r.id} className={same ? 'cmp-row' : 'cmp-row diff'} role="row" style={grid}>
                  <div role="rowheader" className="cmp-req"><span className="muted">{n}.</span> {r.text}
                    {!same && <span className="diff-tag" title={tr('Статусы у кандидатов различаются')}>{tr('различие')}</span>}</div>
                  {checks.map((x, i) => {
                    const st = x?.status
                    return (
                      <div key={cands[i]?.id ?? i} role="cell" className="cmp-cell">
                        {st ? <span className={`st ${STATUS_CLS[st]}`}><StatusIcon status={st} />{STATUS_LABEL[st]}</span>
                          : <span className="muted small">{STATUS_LABEL.pending}</span>}
                        {x?.evidence && st !== 'unknown' && <div className="quote clamp" title={x.evidence}>«{x.evidence}»</div>}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )
        })}
        {diffOnly && hidden > 0 && <p className="muted small" style={{ padding: '10px 14px' }}>{tr`Скрыто совпадающих требований: ${hidden}.`}</p>}

        <div className="cmp-sec" role="row"><span role="cell">{tr('Что уточнить')}</span></div>
        <div className="cmp-row" role="row" style={grid}>
          <div role="rowheader" className="cmp-req">{tr('Противоречия')}</div>
          {cands.map((c) => {
            const list = c.analysis?.result.contradictions ?? []
            return (
              <div key={c.id} role="cell" className="cmp-cell small">
                {list.length ? <ul className="plain">{keyed(list, (x) => x.title).map((x) => <li key={x.key}><Icon name="alert" /> {x.item.title}</li>)}</ul> : <span className="muted">{tr('Не найдено')}</span>}
              </div>
            )
          })}
        </div>
        <div className="cmp-row" role="row" style={grid}>
          <div role="rowheader" className="cmp-req">{tr('Вопросы к интервью')}</div>
          {cands.map((c) => (
            <div key={c.id} role="cell" className="cmp-cell small">
              {c.analysis?.result.interview_questions.length ?? 0}
              <button className="btn-link small no-print" onClick={() => onOpen(c.id)}>{tr('Открыть досье')}</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { useState } from 'react'
import { applyFilters, isFiltered, type Filters } from '../listing'
import { MAX_COMPARE } from '../router'
import type { Matrix } from '../types'
import { candName, KIND_LABEL, REC, STATUS_LABEL, StatusIcon } from '../ui'

export const LEGEND = ['yes', 'claimed', 'unknown', 'no'] as const

// Матрица «кандидаты × требования»: все кандидаты вакансии с общими фильтрами списка.
export function Compare({ matrix, filters, selected, onToggle, onOpen }: {
  matrix: Matrix | null; filters: Filters; selected: string[]
  onToggle: (candidateId: string) => void; onOpen: (candidateId: string) => void
}) {
  const [diffOnly, setDiffOnly] = useState(false)
  if (!matrix) return <div className="empty">{tr('Загрузка…')}</div>
  if (!matrix.rows.length) return <div className="empty">{tr('Загрузите резюме, чтобы сравнить кандидатов.')}</div>
  const byId = new Map(matrix.rows.map((r) => [r.candidate.id, r]))
  const rows = applyFilters(matrix.rows.map((r) => r.candidate), filters).map((c) => byId.get(c.id)!)
  // «Только различия»: скрываем требования, где у всех показанных кандидатов одинаковый статус.
  const cols = matrix.requirements.map((r, i) => ({ r, i }))
    .filter(({ i }) => !diffOnly || new Set(rows.map((x) => x.cells[i]?.status)).size > 1)
  const full = selected.length >= MAX_COMPARE

  return (
    <div className="stack-s">
      <div className="row between no-print">
        <span className="muted small">
          {isFiltered(filters) ? tr`Показано ${rows.length} из ${matrix.rows.length}.` : ''}
        </span>
        <label className="switch small"><input type="checkbox" checked={diffOnly} onChange={(e) => setDiffOnly(e.target.checked)} /> {tr('Только различия')}</label>
      </div>
      {!rows.length ? <div className="empty">{tr('Никто не подходит под фильтр.')}</div> : (
        <div className="matrix-wrap">
          <table className="matrix">
            <caption className="sr-only">{tr('Сравнение кандидатов по требованиям')}</caption>
            <thead>
              <tr>
                <th scope="col" className="sticky">{tr('Кандидат')}<Info about={tr('Матрица')} text={HELP.matrix} /></th>
                <th scope="col">{tr('Балл')}</th>
                {cols.map(({ r }) => (
                  <th scope="col" key={r.id} title={r.text}>
                    <div className="req-h">{r.text}</div>
                    <div className="muted small">{KIND_LABEL[r.kind]}</div>
                  </th>
                ))}
                <th scope="col">{tr('Решение')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ candidate: c, cells }) => {
                const checked = selected.includes(c.id)
                return (
                  <tr key={c.id} className={checked ? 'picked' : undefined}>
                    <th scope="row" className="sticky">
                      <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                        <input type="checkbox" className="pick no-print" checked={checked} disabled={!checked && full}
                          aria-label={tr`Сравнить: ${candName(c)}`} onChange={() => onToggle(c.id)} />
                        <div>
                          <button className="btn-link" style={{ padding: 0 }} onClick={() => onOpen(c.id)}>{candName(c)}</button>
                          {c.recommendation && <div className={`small ${REC[c.recommendation].cls}-fg`}>{REC[c.recommendation].label}</div>}
                        </div>
                      </div>
                    </th>
                    <td className="b">{c.score !== null ? c.score : '…'}</td>
                    {cols.map(({ r, i }) => {
                      const x = cells[i]!
                      return (
                        <td key={r.id} className={`cell s-${x.status}`} title={x.evidence || STATUS_LABEL[x.status]}>
                          <StatusIcon status={x.status} /><span className="sr-only">{STATUS_LABEL[x.status]}</span>
                        </td>
                      )
                    })}
                    <td className="small">{c.decision ? { invite: tr('Интервью'), reserve: tr('Резерв'), reject: tr('Отказ') }[c.decision] : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {diffOnly && cols.length === 0 && <p className="muted pad-s">{tr('У показанных кандидатов статусы по всем требованиям совпадают.')}</p>}
          <div className="legend small">
            {LEGEND.map((s) => <span key={s} className={`s-${s}`}><StatusIcon status={s} /> {STATUS_LABEL[s]}</span>)}
          </div>
        </div>
      )}
    </div>
  )
}

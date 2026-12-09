import type { Matrix } from '../types'
import { KIND_LABEL, REC, STATUS_LABEL, StatusIcon } from '../ui'

export function Compare({ matrix, onOpen }: { matrix: Matrix | null; onOpen: (candidateId: string) => void }) {
  if (!matrix) return <div className="empty">Загрузка…</div>
  if (!matrix.rows.length) return <div className="empty">Загрузите резюме, чтобы сравнить кандидатов.</div>
  return (
    <div className="matrix-wrap">
      <table className="matrix">
        <caption className="sr-only">Сравнение кандидатов по требованиям</caption>
        <thead>
          <tr>
            <th scope="col" className="sticky">Кандидат</th>
            <th scope="col">Балл</th>
            {matrix.requirements.map((r) => (
              <th scope="col" key={r.id} title={r.text}>
                <div className="req-h">{r.text}</div>
                <div className="muted small">{KIND_LABEL[r.kind]}</div>
              </th>
            ))}
            <th scope="col">Решение</th>
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map(({ candidate: c, cells }) => (
            <tr key={c.id}>
              <th scope="row" className="sticky">
                <button className="btn-link" onClick={() => onOpen(c.id)}>{c.display_name}</button>
                {c.recommendation && <div className={`small ${REC[c.recommendation].cls}-fg`}>{REC[c.recommendation].label}</div>}
              </th>
              <td className="b">{c.score !== null ? `${c.score}%` : '…'}</td>
              {cells.map((x) => (
                <td key={x.requirement_id} className={`cell s-${x.status}`} title={x.evidence || STATUS_LABEL[x.status]}>
                  <StatusIcon status={x.status} /><span className="sr-only">{STATUS_LABEL[x.status]}</span>
                </td>
              ))}
              <td className="small">{c.decision ? { invite: 'Интервью', reserve: 'Резерв', reject: 'Отказ' }[c.decision] : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="legend small">
        {(['yes', 'claimed', 'unknown', 'no'] as const).map((s) => (
          <span key={s} className={`s-${s}`}><StatusIcon status={s} /> {STATUS_LABEL[s]}</span>
        ))}
      </div>
    </div>
  )
}

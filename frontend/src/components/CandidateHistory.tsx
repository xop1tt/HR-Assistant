import { useEffect, useState } from 'react'
import { api } from '../api'
import type { AnalysisVersion, HistoryEvent, Status } from '../types'
import { DECISION, REC, STATUS_LABEL } from '../ui'
import { REJECT_REASONS } from './RejectDialog'

const ACTION: Record<string, string> = {
  'candidate.upload': 'Резюме загружено', 'analysis.done': 'Готов анализ ИИ', 'candidate.decision': 'Решение рекрутера',
  'candidate.reanalyze': 'Запущен повторный анализ', 'candidate.consent': 'Согласие на обработку ПДн',
  'candidate.download': 'Скачан файл резюме', 'candidate.export': 'Выгружены данные кандидата',
}
const st = (s: Status | null) => (s ? STATUS_LABEL[s] : 'не оценивалось')
const fmt = (d: string) => new Date(d).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function describe(e: HistoryEvent): string {
  const d = e.details
  if (e.action === 'analysis.done') return `балл ${d.score}, ${REC[d.recommendation as keyof typeof REC]?.label ?? ''}`
  if (e.action === 'candidate.decision') {
    if (!d.decision) return 'решение снято'
    const reason = REJECT_REASONS.find((r) => r.id === d.reason)?.label
    return [DECISION[d.decision as keyof typeof DECISION], reason && `причина: ${reason.toLowerCase()}`, typeof d.comment === 'string' && `«${d.comment}»`]
      .filter(Boolean).join(', ')
  }
  if (e.action === 'candidate.consent') return d.consent === 'given' ? 'получено' : String(d.consent ?? '')
  if (e.action === 'candidate.upload' && typeof d.file === 'string') return d.file
  return ''
}

// Версии анализа с разницей между ними и журнал действий по кандидату.
export function CandidateHistory({ candidateId }: { candidateId: string }) {
  const [versions, setVersions] = useState<AnalysisVersion[] | null>(null)
  const [events, setEvents] = useState<HistoryEvent[] | null>(null)
  useEffect(() => {
    api.analyses(candidateId).then(setVersions).catch(() => setVersions([]))
    api.history(candidateId).then(setEvents).catch(() => setEvents([]))
  }, [candidateId])
  if (!versions || !events) return <p className="muted">Загрузка…</p>

  return (
    <div className="stack">
      <section className="stack-s">
        <h3>Версии анализа · {versions.length}</h3>
        <ol className="versions">
          {versions.map((v, i) => (
            <li key={v.id} className={i === 0 ? 'ver cur' : 'ver'}>
              <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'baseline' }}>
                <span><b className="ver-score">{v.score}</b>{v.score_delta !== null && v.score_delta !== 0 &&
                  <span className={v.score_delta > 0 ? 'tag-good-fg small' : 'tag-bad-fg small'}> {v.score_delta > 0 ? '+' : ''}{v.score_delta}</span>}
                  <span className={`small ${REC[v.recommendation].cls}-fg`}> · {REC[v.recommendation].label}</span></span>
                <span className="muted small">{fmt(v.created_at)}{i === 0 ? ' · текущая' : ''}</span>
              </div>
              <div className="muted small">
                {v.provider} / {v.model}, промпт {v.prompt_version}{v.fallback ? ' · ответила резервная модель' : ''}
                {!v.current_requirements && ' · по прежним требованиям'}
              </div>
              {v.changes.length > 0 && <ul className="ver-changes small">
                {v.changes.map((c) => <li key={c.requirement_id}>{c.text}: {st(c.before)} → <b>{st(c.after)}</b></li>)}
              </ul>}
              {i < versions.length - 1 && v.changes.length === 0 && <div className="muted small">Статусы требований не изменились.</div>}
            </li>
          ))}
        </ol>
      </section>
      <section className="stack-s">
        <h3>Журнал</h3>
        <ol className="timeline">
          {events.map((e, i) => (
            <li key={i}>
              <span className="muted small tl-at">{fmt(e.at)}</span>
              <span><b>{ACTION[e.action] ?? e.action}</b>{describe(e) && <span>: {describe(e)}</span>}
                {e.user && <span className="muted small"> · {e.user}</span>}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

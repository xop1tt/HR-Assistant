import { LOCALE, tr } from '../i18n'
import { keyed } from '../keys'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { AnalysisVersion, HistoryEvent, Status } from '../types'
import { DECISION, REC, STATUS_LABEL } from '../ui'
import { REJECT_REASONS } from './RejectDialog'

const ACTION: Record<string, string> = {
  'candidate.upload': tr('Резюме загружено'), 'analysis.done': tr('Готов анализ ИИ'), 'candidate.decision': tr('Решение рекрутера'),
  'candidate.reanalyze': tr('Запущен повторный анализ'), 'candidate.consent': tr('Согласие на обработку ПДн'),
  'candidate.download': tr('Скачан файл резюме'), 'candidate.export': tr('Выгружены данные кандидата'),
}
const st = (s: Status | null) => (s ? STATUS_LABEL[s] : tr('не оценивалось'))
const fmt = (d: string) => new Date(d).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function describe(e: HistoryEvent): string {
  const details = e.details
  if (e.action === 'analysis.done') return tr`балл ${details.score}, ${REC[details.recommendation as keyof typeof REC]?.label ?? ''}`
  if (e.action === 'candidate.decision') {
    if (!details.decision) return tr('решение снято')
    const reason = REJECT_REASONS.find((r) => r.id === details.reason)?.label
    return [DECISION[details.decision as keyof typeof DECISION], reason && tr`причина: ${reason.toLowerCase()}`, typeof details.comment === 'string' && `«${details.comment}»`]
      .filter(Boolean).join(', ')
  }
  if (e.action === 'candidate.consent') return details.consent === 'given' ? tr('получено') : String(details.consent ?? '')
  if (e.action === 'candidate.upload' && typeof details.file === 'string') return details.file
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
  if (!versions || !events) return <p className="muted">{tr('Загрузка…')}</p>

  return (
    <div className="stack">
      <section className="stack-s">
        <h3>{tr`Версии анализа · ${versions.length}`}</h3>
        <ol className="versions">
          {versions.map((v, i) => (
            <li key={v.id} className={i === 0 ? 'ver cur' : 'ver'}>
              <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'baseline' }}>
                <span><b className="ver-score">{v.score}</b>{v.score_delta !== null && v.score_delta !== 0 &&
                  <span className={v.score_delta > 0 ? 'tag-good-fg small' : 'tag-bad-fg small'}> {v.score_delta > 0 ? '+' : ''}{v.score_delta}</span>}
                  <span className={`small ${REC[v.recommendation].cls}-fg`}> · {REC[v.recommendation].label}</span></span>
                <span className="muted small">{fmt(v.created_at)}{i === 0 ? tr(' · текущая') : ''}</span>
              </div>
              <div className="muted small">
                {tr`${v.provider} / ${v.model}, промпт ${v.prompt_version}${v.fallback ? tr(' · ответила резервная модель') : ''}`}
                {!v.current_requirements && tr(' · по прежним требованиям')}
              </div>
              {v.changes.length > 0 && <ul className="ver-changes small">
                {v.changes.map((c) => <li key={c.requirement_id}>{c.text}: {st(c.before)} → <b>{st(c.after)}</b></li>)}
              </ul>}
              {i < versions.length - 1 && v.changes.length === 0 && <div className="muted small">{tr('Статусы требований не изменились.')}</div>}
            </li>
          ))}
        </ol>
      </section>
      <section className="stack-s">
        <h3>{tr('Журнал')}</h3>
        <ol className="timeline">
          {keyed(events, (e) => `${e.at} ${e.action}`).map(({ key, item: e }) => (
            <li key={key}>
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

import { LOCALE, tr } from '../i18n'
import { keyed } from '../keys'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Candidate, Matrix, QueueItem, Vacancy, VacancyPoolSummary } from '../types'
import { candName, plural, STATUS_LABEL } from '../ui'

const SEG = ['yes', 'claimed', 'unknown', 'no'] as const

// Короткая сводка ИИ по пулу: лидеры, общие пробелы, совет. Делается по кнопке: это вызов модели.
export function PoolSummaryCard({ vacancy, candidates, onOpen }: { vacancy: Vacancy; candidates: Candidate[]; onOpen: (id: string) => void }) {
  const [s, setS] = useState<VacancyPoolSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const doneKey = candidates.filter((c) => c.status === 'done').map((c) => c.id + (c.score ?? '')).join(',')
  useEffect(() => { api.vacancySummary(vacancy.id).then(setS).catch(() => setS(null)) }, [vacancy.id, doneKey, vacancy.requirements])
  if (!s || (s.pool < 2 && !s.summary)) return null
  const make = async () => {
    setBusy(true); setError('')
    try { setS(await api.makeVacancySummary(vacancy.id)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const summary = s.summary
  return (
    <section className="card stack-s" aria-labelledby="pool-h">
      <div className="row between">
        <h3 id="pool-h">{tr('Сводка ИИ по кандидатам')}<Info about={tr('Сводка ИИ')} text={HELP.pool} /></h3>
        <button className="btn" disabled={busy || s.pool < 2} onClick={make}>
          {busy ? tr('Составляю…') : summary ? tr('Обновить') : tr('Составить сводку')}</button>
      </div>
      {summary && <>
        {s.stale && <p className="stale-box small" style={{ borderRadius: 8, margin: 0 }}>{tr('С момента сводки появились новые анализы или изменились требования.')}</p>}
        <p style={{ margin: 0 }}>{summary.summary}</p>
        {summary.leaders.length > 0 && <ol className="pool-leaders">{summary.leaders.map((l) => {
          const leader = candidates.find((y) => y.id === l.candidate_id)
          return <li key={l.candidate_id}><button className="btn-link" onClick={() => onOpen(l.candidate_id)}>{leader ? candName(leader) : l.label}</button>: {l.why}</li>
        })}</ol>}
        {summary.gaps.length > 0 && <div className="small"><b>{tr('Пробелы пула:')}</b><ul className="pool-leaders">{keyed(summary.gaps, String).map(({ key, item }) => <li key={key}>{item}</li>)}</ul></div>}
        {summary.advice && <p className="small" style={{ margin: 0 }}><b>{tr('Совет:')}</b> {summary.advice}</p>}
        <p className="muted small" style={{ margin: 0 }}>{tr`${summary.provider} / ${summary.model} · по ${summary.count} ${plural(summary.count, 'кандидату', 'кандидатам', 'кандидатам')} · ${new Date(summary.created_at).toLocaleString(LOCALE, { dateStyle: 'short', timeStyle: 'short' })}`}</p>
      </>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </section>
  )
}

// Покрытие требований по пулу: у какой доли кандидатов требование подтверждено, заявлено, нет данных или нет.
export function Coverage({ vacancy, candidates }: { vacancy: Vacancy; candidates: Candidate[] }) {
  const [m, setM] = useState<Matrix | null>(null)
  const doneKey = candidates.filter((c) => c.status === 'done').map((c) => c.id + (c.score ?? '')).join(',')
  useEffect(() => { if (doneKey) api.matrix(vacancy.id).then(setM).catch(() => setM(null)) }, [vacancy.id, doneKey, vacancy.requirements])
  if (!doneKey || !m) return null
  const rows = m.rows.filter((r) => r.candidate.status === 'done')
  if (!rows.length) return null
  const stats = m.requirements.map((r, i) => {
    const counts = Object.fromEntries(SEG.map((s) => [s, rows.filter((x) => x.cells[i]?.status === s).length])) as Record<typeof SEG[number], number>
    return { r, n: counts }
  })
  const rare = stats.filter((x) => x.r.kind === 'must').toSorted((a, b) => a.n.yes - b.n.yes)[0]

  return (
    <section className="card stack-s" aria-labelledby="cov-h">
      <div className="row between">
        <h3 id="cov-h">{tr('Покрытие требований')}<Info about={tr('Покрытие требований')} text={HELP.coverageAll} /></h3>
        <span className="muted small">{tr`по ${rows.length} проанализированным`}</span>
      </div>
      <ul className="coverage">
        {stats.map(({ r, n }) => (
          <li key={r.id}>
            <div className="row between small" style={{ flexWrap: 'nowrap' }}>
              <span className="cov-text">{r.text} <span className="muted">· {r.kind === 'must' ? tr('обяз.') : tr('жел.')}</span></span>
              <span className="muted" style={{ whiteSpace: 'nowrap' }}>{tr`подтверждено у ${n.yes} из ${rows.length}`}</span>
            </div>
            <div className="cov-bar" role="img" aria-label={SEG.map((s) => `${STATUS_LABEL[s]}: ${n[s]}`).join(', ')}>
              {SEG.map((s) => n[s] > 0 && <span key={s} className={`seg s-${s}`} style={{ flexGrow: n[s] }} title={`${STATUS_LABEL[s]}: ${n[s]}`} />)}
            </div>
          </li>
        ))}
      </ul>
      {rare && rows.length >= 3 && rare.n.yes / rows.length < 0.34 && (
        <p className="muted small" style={{ margin: 0 }}>
          {tr`Реже всего подтверждается обязательное требование «${rare.r.text}»: у ${rare.n.yes} из ${rows.length}.`}
          {rare.n.unknown > 0 && <> {tr`Ещё у ${rare.n.unknown} ${plural(rare.n.unknown, 'кандидата', 'кандидатов', 'кандидатов')} по нему нет данных в резюме: это стоит уточнить, а не считать отсутствием навыка.`}</>}
          {rare.n.claimed > 0 && <> {tr`У ${rare.n.claimed} навык только заявлен.`}</>}
        </p>
      )}
    </section>
  )
}

const STAGES = [tr('Загружено'), tr('Текст и обезличивание'), tr('Анализ моделью'), tr('Отчёт')] as const
const STAGE_AT: Record<QueueItem['stage'], number> = { queued: 2, retry: 2, running: 2, failed: 2 }

// Очередь обработки: на каком этапе каждое резюме, позиция в очереди, повторы и ошибки.
export function ProcessingQueue({ vacancyId, candidates, onOpen }: { vacancyId: string; candidates: Candidate[]; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<QueueItem[]>([])
  const key = candidates.filter((c) => c.status !== 'done').map((c) => c.id + c.status).join(',')
  useEffect(() => { if (key) api.queue(vacancyId).then(setItems).catch(() => setItems([])); else setItems([]) }, [vacancyId, key])
  if (!items.length) return null
  const label = (q: QueueItem) => q.stage === 'queued' ? (q.position ? tr`в очереди, ${q.position}-й` : tr('в очереди'))
    : q.stage === 'running' ? tr('анализ идёт') : q.stage === 'retry' ? tr('ждёт повтора') : tr('ошибка')

  return (
    <section className="card stack-s" aria-labelledby="q-h">
      <h3 id="q-h">{tr`Обработка · ${items.length}`}</h3>
      <ul className="pq">
        {items.map((q) => (
          <li key={q.candidate_id} className={`pq-row pq-${q.stage}`}>
            <div className="stack-s" style={{ gap: 2, minWidth: 0 }}>
              <button className="btn-link b" style={{ padding: 0 }} onClick={() => onOpen(q.candidate_id)}>{candName(q)}</button>
              <span className="muted small">{q.message}</span>
            </div>
            <ol className="pq-steps" aria-label={tr`Этап: ${label(q)}`}>
              {STAGES.map((s, i) => {
                const at = STAGE_AT[q.stage]
                const st = i < at ? 'done' : i === at ? (q.stage === 'failed' ? 'fail' : 'now') : 'todo'
                return <li key={s} className={`st-${st}`} title={s}><span className="dot" />{s}</li>
              })}
            </ol>
            <span className={`pq-tag small ${q.stage === 'failed' ? 'tag-bad-fg' : q.stage === 'retry' ? 'tag-mid-fg' : 'muted'}`}>{label(q)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

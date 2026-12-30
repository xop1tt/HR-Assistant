import { tr } from '../i18n'
import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { applyFilters, isFiltered, type Filters } from '../listing'
import type { Route } from '../router'
import type { Candidate, CandidateDetail, Decision, RejectReason, Vacancy } from '../types'
import { candName, DECISION } from '../ui'
import { Icon } from './Icon'
import { RejectDialog } from './RejectDialog'
import { Report, type Tab } from './Report'

const KEYS: [string, string][] = [
  ['J / →', tr('следующий')], ['K / ←', tr('предыдущий')],
  ['1', tr('пригласить')], ['2', tr('в резерв')], ['3', tr('отказ с причиной')],
  ['E', tr('панель резюме')], ['I', tr('вопросы к интервью')], ['Esc', tr('выйти из разбора')],
]

// Разбор по одному: очередь кандидатов без решения (с учётом фильтров списка), клавиши для решений.
// Очередь фиксируется при входе, чтобы принятые решения не перемешивали порядок.
export function Triage({ vacancy, candidates, filters, detail, candId, go, onChanged, toggleEv, active, onActivate }: {
  vacancy: Vacancy; candidates: Candidate[]; filters: Filters; detail: CandidateDetail | null; candId: string | null
  go: (r: Route, replace?: boolean) => void; onChanged: () => Promise<void>; toggleEv: () => void
  active: string | null; onActivate: (id: string | null) => void
}) {
  const [queue, setQueue] = useState<string[] | null>(null)
  const [done, setDone] = useState<Record<string, Decision>>({})
  const [finished, setFinished] = useState(false)
  const [tab, setTab] = useState<Tab>('dossier')
  const [rejecting, setRejecting] = useState(false)
  const [help, setHelp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const vid = vacancy.id

  // Очередь собирается, как только загрузился список кандидатов этой вакансии.
  const ready = candidates.length > 0 && candidates.every((c) => c.vacancy_id === vid)
  useEffect(() => {
    if (queue || !ready) return
    setQueue(applyFilters(candidates, filters).filter((c) => c.status === 'done' && !c.decision).map((c) => c.id))
  }, [queue, ready, candidates, filters])

  const idx = queue && candId ? queue.indexOf(candId) : -1
  useEffect(() => {
    if (!queue || finished) return
    if (!queue.length) return
    if (idx < 0 && !candId) go({ page: 'triage', vacancyId: vid, candidateId: queue[0] }, true)
  }, [queue, idx, candId, finished, go, vid])
  useEffect(() => { setTab('dossier'); setError('') }, [candId])

  const moveTo = useCallback((i: number) => {
    if (!queue) return
    if (i >= queue.length) { setFinished(true); go({ page: 'triage', vacancyId: vid }, true); return }
    if (i < 0) return
    setFinished(false)
    go({ page: 'triage', vacancyId: vid, candidateId: queue[i] }, true)
  }, [queue, go, vid])

  const decide = useCallback(async (d: Decision | null, why?: { reason: RejectReason; comment: string }) => {
    if (!candId || busy) return
    if (d === 'reject' && !why) { setRejecting(true); return }
    setBusy(true)
    try {
      await api.decide(candId, d, why)
      setDone((x) => (d ? { ...x, [candId]: d } : Object.fromEntries(Object.entries(x).filter(([id]) => id !== candId))))
      await onChanged()
      if (d) moveTo(idx + 1)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }, [candId, busy, onChanged, moveTo, idx])

  const exit = useCallback(() => go({ page: 'vacancies', vacancyId: vid }), [go, vid])

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (rejecting || e.ctrlKey || e.metaKey || e.altKey) return
      const target = e.target as HTMLElement
      if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      // Коды клавиш не зависят от раскладки: J и О — одна и та же клавиша.
      const code = e.code
      // После конца очереди текущего кандидата нет: «назад» возвращает к последнему.
      const back = () => moveTo(finished && queue ? queue.length - 1 : idx - 1)
      const act: Record<string, () => void> = {
        KeyJ: () => moveTo(idx + 1), ArrowRight: () => moveTo(idx + 1),
        KeyK: back, ArrowLeft: back,
        Digit1: () => decide('invite'), Numpad1: () => decide('invite'),
        Digit2: () => decide('reserve'), Numpad2: () => decide('reserve'),
        Digit3: () => decide('reject'), Numpad3: () => decide('reject'),
        KeyE: toggleEv, KeyI: () => setTab((x) => (x === 'q' ? 'dossier' : 'q')),
        Escape: () => (help ? setHelp(false) : exit()), Slash: () => setHelp((x) => !x),
      }
      const fn = act[code]
      if (!fn || (finished && !['Escape', 'KeyK', 'ArrowLeft'].includes(code))) return
      e.preventDefault()
      fn()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [rejecting, moveTo, queue, idx, decide, toggleEv, exit, help, finished])

  if (!queue) return <div className="empty">{tr('Собираем очередь…')}</div>
  const counts: Record<string, number> = {}
  for (const d of Object.values(done)) counts[d] = (counts[d] ?? 0) + 1
  const SHORT = { invite: tr('интервью'), reserve: tr('резерв'), reject: tr('отказ') } as const
  const summary = (['invite', 'reserve', 'reject'] as const).map((d) => `${SHORT[d]} ${counts[d] ?? 0}`).join(', ')

  if (!queue.length) {
    return (
      <div className="triage-end">
        <Icon name="triage" />
        <h1>{tr('Разбирать некого')}</h1>
        <p className="muted">{isFiltered(filters) ? tr('Под текущий фильтр нет кандидатов без решения.') : tr('У всех проанализированных кандидатов уже есть решение.')}</p>
        <button className="btn" onClick={exit}>{tr('К вакансии')}</button>
      </div>
    )
  }
  if (finished || idx < 0) {
    return (
      <div className="triage-end">
        <Icon name="triage" />
        <h1>{finished ? tr('Очередь разобрана') : tr('Кандидат не из очереди')}</h1>
        <p className="muted">{tr`Решений за этот разбор: ${Object.keys(done).length} из ${queue.length} (${summary}).`}</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button className="btn" onClick={() => moveTo(queue.length - 1)}>{tr('Вернуться к последнему')}</button>
          <button className="btn" onClick={() => go({ page: 'compare', vacancyId: vid })}>{tr('Открыть матрицу')}</button>
          <button className="btn primary" onClick={exit}>{tr('К вакансии')}</button>
        </div>
      </div>
    )
  }

  const cur = queue[idx]
  const doneNow = cur ? done[cur] : undefined
  return (
    <div className="triage">
      <div className="triage-bar no-print">
        <button className="btn-link small" onClick={exit} title={tr('Закончить разбор и вернуться к списку кандидатов. Принятые решения сохранены.')}>{tr('← К списку')}</button>
        <div className="triage-pos" aria-live="polite"><b>{idx + 1}</b> {tr`из ${queue.length}`}</div>
        <div className="triage-prog" aria-hidden="true">
          {queue.map((id, i) => <span key={id} className={`tp ${done[id] ? `d-${done[id]}` : ''} ${i === idx ? 'cur' : ''}`} />)}
        </div>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <button className="icon-btn" aria-label={tr('Предыдущий (K)')} disabled={idx === 0} onClick={() => moveTo(idx - 1)}><Icon name="collapse" /></button>
          <button className="icon-btn" aria-label={tr('Следующий (J)')} onClick={() => moveTo(idx + 1)}><Icon name="expand" /></button>
          <button className={help ? 'icon-btn on' : 'icon-btn'} aria-label={tr('Клавиши')} aria-expanded={help} onClick={() => setHelp(!help)}><Icon name="keyboard" /></button>
        </div>
      </div>
      {help && <div className="keys-help no-print" role="note">
        {KEYS.map(([k, v]) => <span key={k}><kbd>{k}</kbd> {v}</span>)}
      </div>}
      {error && <div className="error-box">{error}</div>}
      {doneNow && <div className="triage-note small">{tr`Решение принято: ${DECISION[doneNow]}. Нажмите 1, 2 или 3, чтобы изменить.`}</div>}
      {detail && detail.id === cur
        ? <Report key={detail.id} cand={detail} requirements={vacancy.requirements} onChanged={onChanged}
            active={active} onActivate={onActivate} tab={tab} onTabChange={setTab}
            onDecide={(d) => decide(d)} onDeleted={() => moveTo(idx + 1)} />
        : <div className="empty">{tr('Загрузка…')}</div>}
      <div className="keys-hint no-print small muted">
        <span><kbd>1</kbd> {tr('пригласить')}</span><span><kbd>2</kbd> {tr('резерв')}</span><span><kbd>3</kbd> {tr('отказ')}</span>
        <span><kbd>J</kbd>/<kbd>K</kbd> {tr('дальше и назад')}</span><span><kbd>E</kbd> {tr('резюме')}</span><span><kbd>I</kbd> {tr('вопросы')}</span><span><kbd>?</kbd> {tr('все клавиши')}</span>
      </div>
      {rejecting && detail && <RejectDialog name={candName(detail)}
        onConfirm={(reason, comment) => { setRejecting(false); decide('reject', { reason, comment }) }}
        onCancel={() => setRejecting(false)} />}
    </div>
  )
}

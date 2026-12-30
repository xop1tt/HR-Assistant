import { LOCALE, tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useLayoutEffect, useState } from 'react'
import { useLater } from '../later'
import { api } from '../api'
import type { AnalysisResult, CandidateDetail, Decision, RejectReason, Requirement, RequirementCheck } from '../types'
import { candName, DECISION, REC, STATUS_LABEL, StatusIcon, recReason, useOwner } from '../ui'
import { CandidateHistory } from './CandidateHistory'
import { Icon } from './Icon'
import { RejectDialog } from './RejectDialog'
import { useConfirm } from './Overlay'
import { ContactsButton, SourceBadge } from './ResumeSources'

export type Tab = 'dossier' | 'q' | 'h'
type Item = { req: Requirement; check: RequirementCheck | undefined; n: number }

const STATUS_CLS = { yes: 'g-yes', claimed: 'g-cl', no: 'g-no', unknown: 'g-unk' } as const

// Досье кандидата: сводка ИИ, основания по каждому требованию со сносками на резюме,
// противоречия, вопросы и решение рекрутера отдельно от рекомендации.
export function Report({ cand, requirements, active, onActivate, onChanged, onDeleted, onClose, tab: tabProp, onTabChange, onDecide }: {
  cand: CandidateDetail; requirements: Requirement[]
  // Вкладку можно вести снаружи (режим разбора переключает её клавишей I).
  tab?: Tab; onTabChange?: (t: Tab) => void
  // Своя обработка решения (режим разбора: переход к следующему кандидату).
  onDecide?: (d: Decision | null) => void
  active: string | null; onActivate: (requirementId: string | null) => void
  onChanged: () => void; onDeleted: () => void; onClose?: () => void
}) {
  const owner = useOwner()
  const ask = useConfirm()
  const [ownTab, setOwnTab] = useState<Tab>('dossier')
  const tab = tabProp ?? ownTab
  const setTab = (t: Tab) => { setOwnTab(t); onTabChange?.(t) }
  const [rejecting, setRejecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const later = useLater()
  const [printing, setPrinting] = useState(false)
  // Подписка до показа досье на экране: печать сразу после открытия не потеряет вопросы к интервью.
  useLayoutEffect(() => {
    const before = () => setPrinting(true)
    const after = () => setPrinting(false)
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after) }
  }, [])
  // Переход к основанию (например, из вопроса к интервью): строка требования видна в досье.
  useEffect(() => {
    if (!active) return
    const row = document.querySelector('.dossier .basis.on')
    row?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [active, tab])
  const a = cand.analysis

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn() } finally { setBusy(false) }
  }
  const decide = (d: Decision | null) => {
    if (onDecide) return onDecide(d)
    if (d === 'reject') return setRejecting(true)
    return run(async () => { await api.decide(cand.id, d); onChanged() })
  }
  const reject = (reason: RejectReason, comment: string) => {
    setRejecting(false)
    void run(async () => { await api.decide(cand.id, 'reject', { reason, comment }); onChanged() })
  }
  const setConsent = (consent: 'unknown' | 'given') => run(async () => { await api.setConsent(cand.id, consent); onChanged() })
  const reanalyze = () => run(async () => { await api.reanalyze(cand.id); onChanged() })
  const fullReport = () => run(async () => { await api.reanalyze(cand.id, true); onChanged() })
  const [opinionError, setOpinionError] = useState('')
  const askSecond = () => run(async () => {
    setOpinionError('')
    try { await api.secondOpinion(cand.id); onChanged() } catch (e) { setOpinionError((e as Error).message) }
  })
  const withdraw = async () => {
    if (!await ask({ title: tr('Кандидат отозвал согласие?'), text: tr('Все его данные (файл, текст, анализ и история решений по нему) будут удалены без возможности восстановления. Отметка об удалении останется в журнале.'), ok: tr('Удалить данные'), danger: true })) return
    await run(async () => { await api.setConsent(cand.id, 'withdrawn'); onDeleted() })
  }

  if (!a) {
    return (
      <article className="dossier">
        <header className="d-head">
          <div className="grow stack-s">
            <div className="muted small row">{cand.file_name}<SourceBadge c={cand} /></div>
            <h1>{candName(cand)}</h1>
            {cand.status === 'error'
              ? <p className="error-box">{cand.error}</p>
              : <p className="muted">{tr('Идёт анализ резюме…')}</p>}
          </div>
          {onClose && <CloseBtn onClick={onClose} />}
        </header>
        {cand.status === 'error' && <div><button className="btn" onClick={reanalyze} disabled={busy}>{tr('Повторить анализ')}</button></div>}
      </article>
    )
  }

  const r = a.result
  const byId = new Map(r.requirements.map((c) => [c.requirement_id, c]))
  const items: Item[] = requirements.map((req, i) => ({ req, check: byId.get(req.id), n: i + 1 }))
  const count = (s: string) => items.filter((x) => (x.check?.status ?? 'unknown') === s).length
  const rec = REC[a.recommendation]
  const failedMust = items.filter((x) => x.req.kind === 'must' && x.check?.status === 'no').map((x) => x.req.text)
  const spans = cand.evidence_spans ?? {}

  const copyQuestions = async () => {
    try {
      await navigator.clipboard.writeText(r.interview_questions.map((q, i) => `${i + 1}. ${q.text}${q.reason ? tr`\n   Зачем: ${q.reason}` : ''}${q.good_answer ? tr`\n   Хороший ответ: ${q.good_answer}` : ''}`).join('\n'))
      setCopied(true)
      later(() => setCopied(false), 1500)
    } catch { /* буфер обмена недоступен */ }
  }

  const reqRow = ({ req, check, n }: Item) => {
    const status = check?.status ?? 'unknown'
    const found = req.id in spans
    const on = active === req.id
    return (
      <li key={req.id} className={`basis ${on ? 'on' : ''}`}>
        <span className={`st ${STATUS_CLS[status]}`}><StatusIcon status={status} />{STATUS_LABEL[status]}</span>
        <div className="stack-s" style={{ gap: 4 }}>
          <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <span className="b">{req.text}</span>
            {status !== 'unknown' && check?.evidence && (
              <button className={on ? 'fn on' : 'fn'} aria-pressed={on} title={found ? tr('Показать в резюме') : tr('Цитата не найдена в тексте резюме')}
                onClick={() => onActivate(on ? null : req.id)}>{n}</button>
            )}
          </div>
          {status !== 'unknown' && check?.evidence && <div className="quote">«{check.evidence}»{!found && <span className="muted small"> {tr('· не найдено в тексте')}</span>}</div>}
          {status === 'unknown' && <div className="muted small">{tr('В резюме не упоминается. Это не значит, что навыка нет: уточните на интервью.')}</div>}
          {status === 'claimed' && !check?.comment && <div className="muted small">{tr('Навык назван, но не подкреплён проектом, сроком или результатом. Уточните на интервью.')}</div>}
          {check?.comment && <div className="muted small">{check.comment}</div>}
        </div>
      </li>
    )
  }

  return (
    <article className="dossier">
      <header className="d-head">
        <div className="grow stack-s">
          <div className="muted small row"><span><a href={api.fileUrl(cand.id)} title={cand.file_name}>{tr('Файл резюме')}</a> · {cand.source && cand.source !== 'upload' ? tr('добавлено') : tr('загружено')} {new Date(cand.created_at).toLocaleDateString(LOCALE)}</span><SourceBadge c={cand} /></div>
          <h1>{candName(cand)}</h1>
          <ContactsButton c={cand} />
        </div>
        <div className="d-score">
          <div className="score-big" aria-label={tr`${a.score} из 100`}><b>{a.score}</b><span>/ 100</span></div>
          <div className="score-note">{tr('совпадение с требованиями')}<Info about={tr('Балл совпадения')} text={HELP.score} /></div>
          <div className={`small b ${rec.cls}-fg`}>{tr`ИИ: ${rec.label}`}<Info about={tr('Рекомендация ИИ')} text={HELP.recommendation} /></div>
          <div className="score-note">{recReason(a.recommendation, a.score, failedMust)}</div>
          {cand.decision && !onDecide && <div className="small b">{tr`Решение: ${DECISION[cand.decision]}`}</div>}
        </div>
        {onClose && <CloseBtn onClick={onClose} />}
      </header>

      {cand.stale && (
        <div className="stale-box" style={{ borderRadius: 8 }}>
          <Icon name="alert" />{tr('Требования вакансии изменились после анализа, оценка может быть неточной.')}
          <button className="btn-link no-print" disabled={busy} onClick={reanalyze}>{tr('Пересчитать')}</button>
        </div>
      )}

      {r.meta?.stage === 'screen' && (
        <div className="notice n-info screen-box">
          <span className="grow">{tr`Предварительная оценка быстрой моделью (${a.model}): кандидат не прошёл отсев, поэтому подробный отчёт сильной моделью не делался.`}</span>
          <button className="btn no-print" disabled={busy} onClick={fullReport}>{tr('Полный отчёт')}</button>
        </div>
      )}

      <p className="d-summary">{r.summary}</p>
      <div className="chips">
        {(['yes', 'claimed', 'unknown', 'no'] as const).map((s) => <span key={s} className={`chip ${STATUS_CLS[s]}`}>{STATUS_LABEL[s]}: {count(s)}</span>)}
        {r.contradictions.length > 0 && <span className="chip g-ct">{tr`Противоречия: ${r.contradictions.length}`}</span>}
      </div>

      <SecondOpinionBlock r={r} requirements={requirements} busy={busy} error={opinionError} onAsk={askSecond} />

      <div role="tablist" aria-label={tr('Разделы досье')} className="tabs no-print">
        <button role="tab" aria-selected={tab === 'dossier'} className={tab === 'dossier' ? 'tab on' : 'tab'} onClick={() => setTab('dossier')}>{tr('Основания')}</button>
        <button role="tab" aria-selected={tab === 'q'} className={tab === 'q' ? 'tab on' : 'tab'} onClick={() => setTab('q')}>{tr`Вопросы к интервью · ${r.interview_questions.length}`}</button>
        <button role="tab" aria-selected={tab === 'h'} className={tab === 'h' ? 'tab on' : 'tab'} onClick={() => setTab('h')}>{tr('История')}</button>
      </div>

      {(tab === 'dossier' || printing) && <>
        {(['must', 'nice'] as const).map((k) => {
          const list = items.filter((x) => x.req.kind === k)
          if (!list.length) return null
          return (
            <section key={k} className="stack-s">
              <h3>{k === 'must' ? tr('Обязательные требования') : tr('Желательные требования')}<Info about={tr('Как читать требования')} text={HELP.statuses} /></h3>
              <ol className="bases">{list.map(reqRow)}</ol>
            </section>
          )
        })}

        {r.contradictions.length > 0 && (
          <section className="stack-s">
            <h3>{tr('Противоречия и сомнительные места')}</h3>
            {r.contradictions.map((x, i) => (
              <div key={i} className="contr"><Icon name="alert" />
                <div className="contr-body">
                  <span className="b">{x.title}</span>
                  {x.quote && <div className="quote">«{x.quote}»</div>}
                  {x.explanation && <p className="small">{x.explanation}</p>}
                </div>
              </div>
            ))}
          </section>
        )}

        {(r.strengths.length > 0 || r.weaknesses.length > 0) && (
          <div className="two">
            {r.strengths.length > 0 && <section className="panel p-good"><h3>{tr('Сильные стороны')}</h3><ul>{r.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
            {r.weaknesses.length > 0 && <section className="panel p-warn"><h3>{tr('Что проверить')}</h3><ul>{r.weaknesses.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
          </div>
        )}
      </>}

      {(tab === 'q' || printing) && <section className="stack-s">
        {printing && <h3>{tr('Вопросы к интервью')}</h3>}
        {r.interview_questions.length
          ? <ol className="questions qlist">{r.interview_questions.map((q, i) => {
              const linked = q.requirement_id ? items.find((x) => x.req.id === q.requirement_id) : undefined
              return (
                <li key={i} className="qa">
                  <p className="qa-text">{i + 1}. {q.text}</p>
                  {(q.reason || q.good_answer || linked) && <dl className="qa-meta">
                    {q.reason && <><dt>{tr('Зачем спросить')}</dt><dd>{q.reason}</dd></>}
                    {linked && <><dt>{tr('Проверяет')}</dt><dd>
                      <button className="btn-link qa-req" title={tr('Открыть основание в досье')}
                        onClick={() => { setTab('dossier'); onActivate(linked.req.id) }}>
                        {linked.n}. {linked.req.text}
                      </button>
                      <span className={`st ${STATUS_CLS[linked.check?.status ?? 'unknown']}`} style={{ marginLeft: 8 }}>{STATUS_LABEL[linked.check?.status ?? 'unknown']}</span>
                    </dd></>}
                    {q.good_answer && <><dt>{tr('Хороший ответ')}</dt><dd>{q.good_answer}</dd></>}
                  </dl>}
                </li>
              )
            })}</ol>
          : <p className="muted">{tr('Вопросов нет.')}</p>}
        {r.interview_questions.length > 0 && <div className="no-print"><button className="btn" onClick={copyQuestions}>{copied ? tr('Скопировано') : tr('Скопировать вопросы')}</button></div>}
      </section>}

      {tab === 'h' && !printing && <CandidateHistory key={`${cand.id}-${a.id}-${cand.decision ?? ''}`} candidateId={cand.id} />}

      {/* Кнопки решения — только в разборе по одному. В досье блок не закрепляется поверх текста:
          решение принимают в списке кандидатов (меню строки) или в разборе. */}
      {!onDecide && <p className="only-print">{cand.decision ? tr`Решение: ${DECISION[cand.decision]}` : tr('Решение не принято')}</p>}
      {onDecide && <section className="decision-bar">
        <div className="grow">
          <div className="b">{tr('Решение рекрутера')}<Info about={tr('Решение рекрутера')} text={HELP.decision} /></div>
          <div className="muted small">{tr`ИИ рекомендует: ${rec.label}`}</div>
        </div>
        <div className="only-print">{cand.decision ? tr`Решение: ${DECISION[cand.decision]}` : tr('Решение не принято')}</div>
        {cand.decision
          ? <div className="row no-print">
              <span className="decision">{DECISION[cand.decision]}</span>
              <button className="btn-link" disabled={busy} onClick={() => decide(null)}>{tr('Изменить')}</button>
            </div>
          : <div className="row no-print">
              <button className="btn primary" disabled={busy} onClick={() => decide('invite')}>{tr('Пригласить')}</button>
              <button className="btn" disabled={busy} onClick={() => decide('reserve')}>{tr('Резерв')}</button>
              <button className="btn danger" disabled={busy} onClick={() => decide('reject')}>{tr('Отказ')}</button>
            </div>}
      </section>}

      {rejecting && <RejectDialog name={candName(cand)} onConfirm={reject} onCancel={() => setRejecting(false)} />}

      <footer className="d-foot">
        <p className="muted small row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Icon name="lock" /><span>
          {tr('Модель получила текст без личных данных')}<Info about={tr('Что видит нейросеть')} text={HELP.privacy} />{tr`. Модель: ${a.provider} / ${a.model}, промпт ${a.prompt_version}.`}</span>
        </p>
        <div className="row consent no-print">
          <label className="small">{tr('Согласие на обработку ПДн:')}
            <select value={cand.consent} disabled={busy} onChange={(e) => setConsent(e.target.value as 'unknown' | 'given')}>
              <option value="unknown">{tr('нет данных')}</option>
              <option value="given">{tr('получено')}</option>
            </select>
          </label><Info about={tr('Согласие на обработку данных')} text={HELP.consent} />
          <button className="btn-link small" disabled={busy} onClick={reanalyze}>{tr('Перезапустить анализ')}</button>
          <button className="btn-link small" onClick={() => window.print()}>{tr('Печать или PDF')}</button>
          {owner && <a className="btn-link small" href={api.exportUrl(cand.id)}>{tr('Выгрузить данные кандидата')}</a>}
          <button className="btn-link small danger-link" disabled={busy} onClick={withdraw}>{tr('Согласие отозвано: удалить данные')}</button>
        </div>
      </footer>
    </article>
  )
}

function CloseBtn({ onClick }: { onClick: () => void }) {
  return (
    <button className="icon-btn no-print" aria-label={tr('Закрыть досье')} onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
    </button>
  )
}

// Второе мнение: отчёт другой модели и требования, по которым модели разошлись. Основная оценка не меняется.
function SecondOpinionBlock({ r, requirements, busy, error, onAsk }: {
  r: AnalysisResult
  requirements: Requirement[]; busy: boolean; error: string; onAsk: () => void
}) {
  const op = r.second_opinion
  if (!op) {
    return (
      <div className="row second-ask no-print">
        <button className="btn" disabled={busy} onClick={onAsk}>{busy ? tr('Спрашиваю…') : tr('Второе мнение')}</button>
        <Info about={tr('Второе мнение')} text={HELP.second} />
        {error && <span className="tag-bad-fg small" role="alert">{error}</span>}
      </div>
    )
  }
  const text = (id: string) => requirements.find((q) => q.id === id)?.text ?? tr('требование удалено')
  const rec = REC[op.recommendation]
  return (
    <section className="second stack-s">
      <div className="row between">
        <h3>{tr`Второе мнение · ${op.provider} / ${op.model}`}</h3>
        <span className="small"><b>{op.score}</b> · <span className={`${rec.cls}-fg`}>{rec.label}</span></span>
      </div>
      <p className="small">{op.agree && op.diffs.length === 0
        ? tr('Модели согласны по рекомендации и по всем требованиям.')
        : op.agree ? tr('Рекомендация совпадает, но по некоторым требованиям модели разошлись:') : tr('Модели разошлись в рекомендации. Расхождения по требованиям:')}</p>
      {op.diffs.length > 0 && <ul className="second-diffs">{op.diffs.map((d) => (
        <li key={d.requirement_id}>
          <span className="b">{text(d.requirement_id)}</span>{tr`: основная модель — ${STATUS_LABEL[d.main].toLowerCase()}, вторая — ${STATUS_LABEL[d.other].toLowerCase()}`}
          {(d.comment || d.evidence) && <div className="muted small">{d.evidence ? `«${d.evidence}» ` : ''}{d.comment}</div>}
        </li>
      ))}</ul>}
      {op.summary && <p className="muted small">{op.summary}</p>}
      <div className="row no-print">
        <button className="btn-link" disabled={busy} onClick={onAsk}>{tr('Спросить ещё раз')}</button>
        {error && <span className="tag-bad-fg small" role="alert">{error}</span>}
      </div>
    </section>
  )
}

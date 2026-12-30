import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { keyed } from '../keys'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useLayoutEffect, useState } from 'react'
import { useLater } from '../later'
import { api } from '../api'
import type { AnalysisResult, CandidateDetail, Decision, InterviewQuestion, RejectReason, Requirement, RequirementCheck } from '../types'
import { candName, DECISION, REC, STATUS_LABEL, StatusIcon, recReason, useOwner } from '../ui'
import { CandidateHistory } from './CandidateHistory'
import { Icon } from './Icon'
import { RejectDialog } from './RejectDialog'
import { useConfirm } from './Overlay'
import { ContactsButton, SourceBadge } from './ResumeSources'

export type Tab = 'dossier' | 'q' | 'h'
type Analysis = NonNullable<CandidateDetail['analysis']>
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
  const ask = useConfirm()
  const [ownTab, setOwnTab] = useState<Tab>('dossier')
  const tab = tabProp ?? ownTab
  const setTab = (t: Tab) => { setOwnTab(t); onTabChange?.(t) }
  const [rejecting, setRejecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const printing = usePrinting()
  // Переход к основанию (например, из вопроса к интервью): строка требования видна в досье.
  useEffect(() => {
    if (!active) return
    const row = document.querySelector('.dossier .basis.on')
    row?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [active, tab])
  const analysis = cand.analysis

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
    inBackground(run(async () => { await api.decide(cand.id, 'reject', { reason, comment }); onChanged() }))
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

  if (!analysis) return <Unanalyzed cand={cand} busy={busy} onRetry={reanalyze} onClose={onClose} />

  const result = analysis.result
  const byId = new Map(result.requirements.map((c) => [c.requirement_id, c]))
  const items: Item[] = requirements.map((req, i) => ({ req, check: byId.get(req.id), n: i + 1 }))
  const count = (s: string) => items.filter((x) => (x.check?.status ?? 'unknown') === s).length
  const rec = REC[analysis.recommendation]
  const failedMust = items.filter((x) => x.req.kind === 'must' && x.check?.status === 'no').map((x) => x.req.text)
  const spans = cand.evidence_spans ?? {}

  return (
    <article className="dossier">
      <ReportHead cand={cand} analysis={analysis} failedMust={failedMust} showDecision={!onDecide} onClose={onClose} />

      {cand.stale && (
        <div className="stale-box" style={{ borderRadius: 8 }}>
          <Icon name="alert" />{tr('Требования вакансии изменились после анализа, оценка может быть неточной.')}
          <button className="btn-link no-print" disabled={busy} onClick={reanalyze}>{tr('Пересчитать')}</button>
        </div>
      )}

      {result.meta?.stage === 'screen' && (
        <div className="notice n-info screen-box">
          <span className="grow">{tr`Предварительная оценка быстрой моделью (${analysis.model}): кандидат не прошёл отсев, поэтому подробный отчёт сильной моделью не делался.`}</span>
          <button className="btn no-print" disabled={busy} onClick={fullReport}>{tr('Полный отчёт')}</button>
        </div>
      )}

      <p className="d-summary">{result.summary}</p>
      <div className="chips">
        {(['yes', 'claimed', 'unknown', 'no'] as const).map((s) => <span key={s} className={`chip ${STATUS_CLS[s]}`}>{STATUS_LABEL[s]}: {count(s)}</span>)}
        {result.contradictions.length > 0 && <span className="chip g-ct">{tr`Противоречия: ${result.contradictions.length}`}</span>}
      </div>

      <SecondOpinionBlock r={result} requirements={requirements} busy={busy} error={opinionError} onAsk={askSecond} />

      <div role="tablist" aria-label={tr('Разделы досье')} className="tabs no-print">
        <button role="tab" aria-selected={tab === 'dossier'} className={tab === 'dossier' ? 'tab on' : 'tab'} onClick={() => setTab('dossier')}>{tr('Основания')}</button>
        <button role="tab" aria-selected={tab === 'q'} className={tab === 'q' ? 'tab on' : 'tab'} onClick={() => setTab('q')}>{tr`Вопросы к интервью · ${result.interview_questions.length}`}</button>
        <button role="tab" aria-selected={tab === 'h'} className={tab === 'h' ? 'tab on' : 'tab'} onClick={() => setTab('h')}>{tr('История')}</button>
      </div>

      {(tab === 'dossier' || printing) && <Bases result={result} items={items} spans={spans} active={active} onActivate={onActivate} />}

      {(tab === 'q' || printing) && <Questions questions={result.interview_questions} items={items} printing={printing}
        onOpenBasis={(id) => { setTab('dossier'); onActivate(id) }} />}

      {tab === 'h' && !printing && <CandidateHistory key={`${cand.id}-${analysis.id}-${cand.decision ?? ''}`} candidateId={cand.id} />}

      {/* Кнопки решения — только в разборе по одному. В досье блок не закрепляется поверх текста:
          решение принимают в списке кандидатов (меню строки) или в разборе. */}
      {!onDecide && <p className="only-print">{cand.decision ? tr`Решение: ${DECISION[cand.decision]}` : tr('Решение не принято')}</p>}
      {onDecide && <DecisionBar decision={cand.decision} label={rec.label} busy={busy} onDecide={decide} />}

      {rejecting && <RejectDialog name={candName(cand)} onConfirm={reject} onCancel={() => setRejecting(false)} />}

      <ReportFoot cand={cand} analysis={analysis} busy={busy} onConsent={setConsent} onReanalyze={reanalyze} onWithdraw={withdraw} />
    </article>
  )
}

// Печать: в неё попадают и основания, и вопросы, какая бы вкладка ни была открыта.
function usePrinting() {
  const [printing, setPrinting] = useState(false)
  // Подписка до показа досье на экране: печать сразу после открытия не потеряет вопросы к интервью.
  useLayoutEffect(() => {
    const before = () => setPrinting(true)
    const after = () => setPrinting(false)
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after) }
  }, [])
  return printing
}

function Unanalyzed({ cand, busy, onRetry, onClose }: { cand: CandidateDetail; busy: boolean; onRetry: () => void; onClose?: () => void }) {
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
      {cand.status === 'error' && <div><button className="btn" onClick={onRetry} disabled={busy}>{tr('Повторить анализ')}</button></div>}
    </article>
  )
}

function ReportHead({ cand, analysis, failedMust, showDecision, onClose }: {
  cand: CandidateDetail; analysis: Analysis; failedMust: string[]; showDecision: boolean; onClose?: () => void
}) {
  const rec = REC[analysis.recommendation]
  const who = (
    <div className="grow stack-s">
      <div className="muted small row"><span><a href={api.fileUrl(cand.id)} title={cand.file_name}>{tr('Файл резюме')}</a> · {cand.source && cand.source !== 'upload' ? tr('добавлено') : tr('загружено')} {new Date(cand.created_at).toLocaleDateString(LOCALE)}</span><SourceBadge c={cand} /></div>
      <h1>{candName(cand)}</h1>
      <ContactsButton c={cand} />
    </div>
  )
  const score = (
    <div className="d-score">
      <div className="score-big" aria-label={tr`${analysis.score} из 100`}><b>{analysis.score}</b><span>/ 100</span></div>
      <div className="score-note">{tr('совпадение с требованиями')}<Info about={tr('Балл совпадения')} text={HELP.score} /></div>
      <div className={`small b ${rec.cls}-fg`}>{tr`ИИ: ${rec.label}`}<Info about={tr('Рекомендация ИИ')} text={HELP.recommendation} /></div>
      <div className="score-note">{recReason(analysis.recommendation, analysis.score, failedMust)}</div>
      {cand.decision && showDecision && <div className="small b">{tr`Решение: ${DECISION[cand.decision]}`}</div>}
    </div>
  )
  return (
    <header className="d-head">
      {who}
      {score}
      {onClose && <CloseBtn onClick={onClose} />}
    </header>
  )
}

// Строка требования: оценка, цитата со сноской и пояснение, если его стоит дать.
function Basis({ item: { req, check, n }, found, on, onActivate }: {
  item: Item; found: boolean; on: boolean; onActivate: (requirementId: string | null) => void
}) {
  const status = check?.status ?? 'unknown'
  const evidence = status === 'unknown' ? '' : check?.evidence
  return (
    <li className={`basis ${on ? 'on' : ''}`}>
      <span className={`st ${STATUS_CLS[status]}`}><StatusIcon status={status} />{STATUS_LABEL[status]}</span>
      <div className="stack-s" style={{ gap: 4 }}>
        <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
          <span className="b">{req.text}</span>
          {evidence && (
            <button className={on ? 'fn on' : 'fn'} aria-pressed={on} title={found ? tr('Показать в резюме') : tr('Цитата не найдена в тексте резюме')}
              onClick={() => onActivate(on ? null : req.id)}>{n}</button>
          )}
        </div>
        {evidence && <div className="quote">«{evidence}»{!found && <span className="muted small"> {tr('· не найдено в тексте')}</span>}</div>}
        {status === 'unknown' && <div className="muted small">{tr('В резюме не упоминается. Это не значит, что навыка нет: уточните на интервью.')}</div>}
        {status === 'claimed' && !check?.comment && <div className="muted small">{tr('Навык назван, но не подкреплён проектом, сроком или результатом. Уточните на интервью.')}</div>}
        {check?.comment && <div className="muted small">{check.comment}</div>}
      </div>
    </li>
  )
}

function Bases({ result, items, spans, active, onActivate }: {
  result: AnalysisResult; items: Item[]; spans: CandidateDetail['evidence_spans']; active: string | null
  onActivate: (requirementId: string | null) => void
}) {
  return (
    <>
      {(['must', 'nice'] as const).map((k) => {
        const list = items.filter((x) => x.req.kind === k)
        if (!list.length) return null
        return (
          <section key={k} className="stack-s">
            <h3>{k === 'must' ? tr('Обязательные требования') : tr('Желательные требования')}<Info about={tr('Как читать требования')} text={HELP.statuses} /></h3>
            <ol className="bases">{list.map((item) => <Basis key={item.req.id} item={item} found={item.req.id in spans} on={active === item.req.id} onActivate={onActivate} />)}</ol>
          </section>
        )
      })}

      {result.contradictions.length > 0 && (
        <section className="stack-s">
          <h3>{tr('Противоречия и сомнительные места')}</h3>
          {keyed(result.contradictions, (x) => x.title).map(({ key, item: x }) => (
            <div key={key} className="contr"><Icon name="alert" />
              <div className="contr-body">
                <span className="b">{x.title}</span>
                {x.quote && <div className="quote">«{x.quote}»</div>}
                {x.explanation && <p className="small">{x.explanation}</p>}
              </div>
            </div>
          ))}
        </section>
      )}

      {(result.strengths.length > 0 || result.weaknesses.length > 0) && (
        <div className="two">
          {result.strengths.length > 0 && <section className="panel p-good"><h3>{tr('Сильные стороны')}</h3><ul>{keyed(result.strengths, String).map(({ key, item }) => <li key={key}>{item}</li>)}</ul></section>}
          {result.weaknesses.length > 0 && <section className="panel p-warn"><h3>{tr('Что проверить')}</h3><ul>{keyed(result.weaknesses, String).map(({ key, item }) => <li key={key}>{item}</li>)}</ul></section>}
        </div>
      )}
    </>
  )
}

function Questions({ questions, items, printing, onOpenBasis }: {
  questions: InterviewQuestion[]; items: Item[]; printing: boolean; onOpenBasis: (requirementId: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const later = useLater()
  const copyQuestions = async () => {
    try {
      await navigator.clipboard.writeText(questions.map((q, i) => `${i + 1}. ${q.text}${q.reason ? tr`\n   Зачем: ${q.reason}` : ''}${q.good_answer ? tr`\n   Хороший ответ: ${q.good_answer}` : ''}`).join('\n'))
      setCopied(true)
      later(() => setCopied(false), 1500)
    } catch { /* буфер обмена недоступен */ }
  }
  return (
    <section className="stack-s">
      {printing && <h3>{tr('Вопросы к интервью')}</h3>}
      {questions.length
        ? <ol className="questions qlist">{keyed(questions, (q) => q.text).map(({ key, item: q }, i) => (
            <Question key={key} q={q} n={i + 1} onOpenBasis={onOpenBasis} linked={items.find((x) => x.req.id === q.requirement_id)} />
          ))}</ol>
        : <p className="muted">{tr('Вопросов нет.')}</p>}
      {questions.length > 0 && <div className="no-print"><button className="btn" onClick={copyQuestions}>{copied ? tr('Скопировано') : tr('Скопировать вопросы')}</button></div>}
    </section>
  )
}

function Question({ q, n, linked, onOpenBasis }: { q: InterviewQuestion; n: number; linked: Item | undefined; onOpenBasis: (requirementId: string) => void }) {
  return (
    <li className="qa">
      <p className="qa-text">{n}. {q.text}</p>
      {(q.reason || q.good_answer || linked) && <dl className="qa-meta">
        {q.reason && <><dt>{tr('Зачем спросить')}</dt><dd>{q.reason}</dd></>}
        {linked && <><dt>{tr('Проверяет')}</dt><dd>
          <button className="btn-link qa-req" title={tr('Открыть основание в досье')}
            onClick={() => onOpenBasis(linked.req.id)}>
            {linked.n}. {linked.req.text}
          </button>
          <span className={`st ${STATUS_CLS[linked.check?.status ?? 'unknown']}`} style={{ marginLeft: 8 }}>{STATUS_LABEL[linked.check?.status ?? 'unknown']}</span>
        </dd></>}
        {q.good_answer && <><dt>{tr('Хороший ответ')}</dt><dd>{q.good_answer}</dd></>}
      </dl>}
    </li>
  )
}

function DecisionBar({ decision, label, busy, onDecide }: {
  decision: Decision | null; label: string; busy: boolean; onDecide: (d: Decision | null) => void
}) {
  return (
    <section className="decision-bar">
      <div className="grow">
        <div className="b">{tr('Решение рекрутера')}<Info about={tr('Решение рекрутера')} text={HELP.decision} /></div>
        <div className="muted small">{tr`ИИ рекомендует: ${label}`}</div>
      </div>
      <div className="only-print">{decision ? tr`Решение: ${DECISION[decision]}` : tr('Решение не принято')}</div>
      {decision
        ? <div className="row no-print">
            <span className="decision">{DECISION[decision]}</span>
            <button className="btn-link" disabled={busy} onClick={() => onDecide(null)}>{tr('Изменить')}</button>
          </div>
        : <div className="row no-print">
            <button className="btn primary" disabled={busy} onClick={() => onDecide('invite')}>{tr('Пригласить')}</button>
            <button className="btn" disabled={busy} onClick={() => onDecide('reserve')}>{tr('Резерв')}</button>
            <button className="btn danger" disabled={busy} onClick={() => onDecide('reject')}>{tr('Отказ')}</button>
          </div>}
    </section>
  )
}

function ReportFoot({ cand, analysis, busy, onConsent, onReanalyze, onWithdraw }: {
  cand: CandidateDetail; analysis: Analysis; busy: boolean
  onConsent: (consent: 'unknown' | 'given') => void; onReanalyze: () => void; onWithdraw: () => void
}) {
  const owner = useOwner()
  const consent = (
    <label className="small">{tr('Согласие на обработку ПДн:')}
      <select value={cand.consent} disabled={busy} onChange={(e) => onConsent(e.target.value as 'unknown' | 'given')}>
        <option value="unknown">{tr('нет данных')}</option>
        <option value="given">{tr('получено')}</option>
      </select>
    </label>
  )
  return (
    <footer className="d-foot">
      <p className="muted small row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Icon name="lock" /><span>
        {tr('Модель получила текст без личных данных')}<Info about={tr('Что видит нейросеть')} text={HELP.privacy} />{tr`. Модель: ${analysis.provider} / ${analysis.model}, промпт ${analysis.prompt_version}.`}</span>
      </p>
      <div className="row consent no-print">
        {consent}<Info about={tr('Согласие на обработку данных')} text={HELP.consent} />
        <button className="btn-link small" disabled={busy} onClick={onReanalyze}>{tr('Перезапустить анализ')}</button>
        <button className="btn-link small" onClick={() => window.print()}>{tr('Печать или PDF')}</button>
        {owner && <a className="btn-link small" href={api.exportUrl(cand.id)}>{tr('Выгрузить данные кандидата')}</a>}
        <button className="btn-link small danger-link" disabled={busy} onClick={onWithdraw}>{tr('Согласие отозвано: удалить данные')}</button>
      </div>
    </footer>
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

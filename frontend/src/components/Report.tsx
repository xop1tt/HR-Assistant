import { useEffect, useState } from 'react'
import { api } from '../api'
import type { CandidateDetail, Decision, Requirement } from '../types'
import { DECISION, KIND_LABEL, REC, STATUS_LABEL, ScoreBar, StatusIcon } from '../ui'

type Tab = 'sum' | 'req' | 'q' | 'c'

const GROUPS = [
  { key: 'yes', cls: 'g-yes' }, { key: 'no', cls: 'g-no' }, { key: 'unknown', cls: 'g-unk' },
] as const

export function Report({ cand, requirements, onChanged, onDeleted, onClose }: {
  cand: CandidateDetail; requirements: Requirement[]; onChanged: () => void; onDeleted: () => void; onClose?: () => void
}) {
  const [tab, setTab] = useState<Tab>('sum')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [printing, setPrinting] = useState(false)
  useEffect(() => {
    const before = () => setPrinting(true)
    const after = () => setPrinting(false)
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after) }
  }, [])
  const a = cand.analysis

  const decide = async (d: Decision | null) => {
    setBusy(true)
    try { await api.decide(cand.id, d); onChanged() } finally { setBusy(false) }
  }
  const setConsent = async (consent: 'unknown' | 'given') => {
    setBusy(true)
    try { await api.setConsent(cand.id, consent); onChanged() } finally { setBusy(false) }
  }
  const withdraw = async () => {
    if (!confirm('Кандидат отозвал согласие? Все его данные (файл, текст, анализ) будут удалены без возможности восстановления.')) return
    setBusy(true)
    try { await api.setConsent(cand.id, 'withdrawn'); onDeleted() } finally { setBusy(false) }
  }
  const reanalyze = async () => {
    setBusy(true)
    try { await api.reanalyze(cand.id); onChanged() } finally { setBusy(false) }
  }

  if (!a) {
    return (
      <article className="report">
        <header className="report-head">
          <div className="grow">
            <div className="muted small">Отчёт по кандидату · {cand.file_name}</div>
            <h2>{cand.display_name}</h2>
            {cand.status === 'error'
              ? <p className="error-box">{cand.error}</p>
              : <p className="muted">Идёт анализ резюме…</p>}
          </div>
          {onClose && <CloseBtn onClick={onClose} />}
        </header>
        {cand.status === 'error' && <div className="pad"><button className="btn" onClick={reanalyze} disabled={busy}>Повторить анализ</button></div>}
      </article>
    )
  }

  const r = a.result
  const byId = new Map(r.requirements.map((c) => [c.requirement_id, c]))
  const items = requirements.map((q) => ({ req: q, check: byId.get(q.id) }))
  const groups = GROUPS.map((g) => ({ ...g, items: items.filter((x) => (x.check?.status ?? 'unknown') === g.key) }))
  const rec = REC[a.recommendation]
  const tabs: [Tab, string][] = [
    ['sum', 'Сводка'], ['req', 'Требования'],
    ['q', `Вопросы для интервью · ${r.interview_questions.length}`], ['c', `Противоречия · ${r.contradictions.length}`],
  ]

  const copyQuestions = async () => {
    await navigator.clipboard.writeText(r.interview_questions.map((q, i) => `${i + 1}. ${q}`).join('\n'))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <article className="report">
      <header className="report-head">
        <div className="grow">
          <div className="muted small">Отчёт по кандидату · <a href={api.fileUrl(cand.id)}>{cand.file_name}</a></div>
          <h2>{cand.display_name}</h2>
          <span className={`tag ${rec.cls}`}>Рекомендация ИИ: {rec.label}</span>
          <p className="summary">{r.summary}</p>
        </div>
        <div className="score-box">
          <div className="score">{a.score}%</div>
          <div className="muted small">соответствие вакансии</div>
          <ScoreBar score={a.score} />
        </div>
        {onClose && <CloseBtn onClick={onClose} />}
      </header>

      {cand.stale && (
        <div className="stale-box">
          Требования вакансии изменились после анализа, оценка может быть неточной.
          <button className="btn-link no-print" disabled={busy} onClick={reanalyze}>Пересчитать</button>
        </div>
      )}
      <div role="tablist" aria-label="Разделы отчёта" className="tabs no-print">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'tab on' : 'tab'} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      <div className="pad stack">
        {(tab === 'sum' || printing) && <>
          <div className="two">
            <section className="panel p-good"><h3>Сильные стороны</h3>
              {r.strengths.length ? <ul>{r.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="muted">Не выделены</p>}
            </section>
            <section className="panel p-warn"><h3>Слабые стороны</h3>
              {r.weaknesses.length ? <ul>{r.weaknesses.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="muted">Не выделены</p>}
            </section>
          </div>
          <div className="chips">
            {groups.map((g) => <span key={g.key} className={`chip ${g.cls}`}>{STATUS_LABEL[g.key]}: {g.items.length}</span>)}
          </div>
        </>}

        {(tab === 'req' || printing) && <>
          {groups.map((g) => (
            <section key={g.key} className="stack-s">
              <h3 className={g.cls + ' fg'}>{STATUS_LABEL[g.key]} · {g.items.length}</h3>
              {g.items.length === 0 && <p className="muted">Нет</p>}
              {g.items.map(({ req, check }) => (
                <div key={req.id} className={`req-item ${g.cls}`}>
                  <span className="icon"><StatusIcon status={g.key} /></span>
                  <div>
                    <div className="b">{req.text} <span className="muted small">· {KIND_LABEL[req.kind]}</span></div>
                    {check?.evidence && <div className="small">«{check.evidence}»</div>}
                    {check?.comment && <div className="small muted">{check.comment}</div>}
                  </div>
                </div>
              ))}
            </section>
          ))}
          <p className="muted small">«Не проверить по резюме» значит, что в тексте нет данных. Такие пункты лучше уточнить на интервью.</p>
        </>}

        {(tab === 'q' || printing) && <>
          {r.interview_questions.length
            ? <ol className="questions">{r.interview_questions.map((q, i) => <li key={i}>{q}</li>)}</ol>
            : <p className="muted">Вопросов нет.</p>}
          {r.interview_questions.length > 0 && <div><button className="btn" onClick={copyQuestions}>{copied ? 'Скопировано' : 'Скопировать вопросы'}</button></div>}
        </>}

        {(tab === 'c' || printing) && (r.contradictions.length
          ? r.contradictions.map((x, i) => <div key={i} className="contr">{x}</div>)
          : <p className="ok-box">Противоречий в резюме не найдено.</p>)}
      </div>

      <footer className="report-foot">
        <div className="b">Решение рекрутера</div>
        <div className="only-print">{cand.decision ? `Решение: ${DECISION[cand.decision]}` : 'Решение не принято'}</div>
        {cand.decision
          ? <div className="row no-print">
              <span className="decision">Ваше решение: {DECISION[cand.decision]}</span>
              <button className="btn-link" disabled={busy} onClick={() => decide(null)}>Изменить</button>
            </div>
          : <div className="row no-print">
              <button className="btn primary" disabled={busy} onClick={() => decide('invite')}>Пригласить на интервью</button>
              <button className="btn" disabled={busy} onClick={() => decide('reserve')}>В резерв</button>
              <button className="btn danger" disabled={busy} onClick={() => decide('reject')}>Отказать</button>
            </div>}
        <p className="muted small">
          ИИ только рекомендует, решение принимаете вы. Модели передавался обезличенный текст: пол, возраст, фото,
          семейное положение, гражданство и национальность не учитывались. Модель: {a.provider} / {a.model}.{' '}
          <button className="btn-link small no-print" disabled={busy} onClick={reanalyze}>Перезапустить анализ</button>
        </p>
        <div className="row consent no-print">
          <label className="small">Согласие на обработку ПДн:{' '}
            <select value={cand.consent} disabled={busy} onChange={(e) => setConsent(e.target.value as 'unknown' | 'given')}>
              <option value="unknown">нет данных</option>
              <option value="given">получено</option>
            </select>
          </label>
          <button className="btn-link small" onClick={() => window.print()}>Печать или PDF</button>
          <a className="btn-link small" href={api.exportUrl(cand.id)}>Выгрузить данные кандидата</a>
          <button className="btn-link small danger-link" disabled={busy} onClick={withdraw}>Согласие отозвано: удалить данные</button>
        </div>
      </footer>
    </article>
  )
}

function CloseBtn({ onClick }: { onClick: () => void }) {
  return (
    <button className="icon-btn" aria-label="Закрыть отчёт" onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
    </button>
  )
}

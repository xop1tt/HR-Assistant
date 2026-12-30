import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { keyed } from '../keys'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { CandidateDetail, ChatMessage } from '../types'
import { Icon } from './Icon'
import { useConfirm } from './Overlay'

// Чат рекрутера с моделью по одному резюме. Модель видит вакансию, итог анализа и обезличенный текст;
// переписка хранится у кандидата и удаляется вместе с ним.
const STARTERS = [
  tr('Что уточнить у кандидата на интервью?'),
  tr('Чем подтверждён опыт по обязательным требованиям?'),
  tr('Есть ли в резюме противоречия или пробелы?'),
]

const time = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function ResumeChat({ cand }: { cand: CandidateDetail }) {
  const ask = useConfirm()
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null)
  const [text, setText] = useState('')
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setMsgs(null); setError(''); setPending(''); setText('')
    api.chat(cand.id).then(setMsgs).catch((e) => { setMsgs([]); setError((e as Error).message) })
  }, [cand.id])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs, pending])

  const noText = !(cand.anonymized_text ?? '').trim()
  const send = async (q: string) => {
    const question = q.trim()
    if (!question || pending) return
    setPending(question); setText(''); setError('')
    try { setMsgs(await api.askChat(cand.id, question)) } catch (e) {
      setError((e as Error).message); setText(question)
    } finally { setPending('') }
  }
  const clear = async () => {
    if (!await ask({ title: tr('Очистить переписку?'), ok: tr('Очистить'), danger: true,
      text: tr('Вопросы и ответы по этому резюме удалятся для всех, кто видит кандидата.') })) return
    try { await api.clearChat(cand.id); setMsgs([]) } catch (e) { setError((e as Error).message) }
  }

  const actions = (
    <div className="row" style={{ gap: 4 }}>
      {Boolean(msgs?.length) && <button type="button" className="icon-btn" title={tr('Очистить переписку')} aria-label={tr('Очистить переписку')} onClick={clear}><Icon name="trash" /></button>}
      <button type="submit" className="btn primary sm" disabled={!text.trim() || Boolean(pending) || noText}>{tr('Спросить')}</button>
    </div>
  )
  return (
    <div className="chat">
      <div className="chat-log scroll" aria-live="polite">
        <div className="small muted row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Icon name="lock" />
          {tr('Модель не видит имя и контакты кандидата.')}<Info about={tr('Чат с ИИ')} text={HELP.chat} /></div>
        {msgs === null && <p className="muted small">{tr('Загрузка…')}</p>}
        {msgs?.length === 0 && !pending && !noText && <div className="chat-starters">
          <p className="muted small" style={{ margin: 0 }}>{tr('Спросите что-нибудь об этом резюме, например:')}</p>
          {STARTERS.map((q) => <button key={q} className="btn sm" onClick={() => send(q)}>{q}</button>)}
        </div>}
        {noText && <p className="muted small">{tr('Текст резюме ещё не извлечён: спросить модель пока не о чем.')}</p>}
        {msgs && keyed(msgs, (m) => `${m.at} ${m.role}`).map(({ key, item: m }) => (
          <div key={key} className={`chat-msg ${m.role}`}>
            <div className="chat-meta">{m.role === 'user' ? (m.author || tr('Вы')) : tr`ИИ${m.model ? ` · ${m.model}` : ''}`}{m.at && ` · ${time(m.at)}`}</div>
            <div className="chat-text">{m.text}</div>
          </div>
        ))}
        {pending && <>
          <div className="chat-msg user"><div className="chat-text">{pending}</div></div>
          <div className="chat-msg assistant"><div className="chat-text muted">{tr('Модель думает…')}</div></div>
        </>}
        {error && <p className="error-box small" role="alert">{error}</p>}
        <div ref={end} />
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); inBackground(send(text)) }}>
        <textarea ref={input} rows={2} value={text} maxLength={2000} disabled={noText} placeholder={tr('Вопрос о кандидате…')} title={tr('Enter — отправить, Shift+Enter — новая строка')}
          aria-label={tr('Вопрос модели о резюме')} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); inBackground(send(text)) } }} />
        <div className="row between" style={{ flexWrap: 'nowrap' }}>
          <span className="muted small" title={tr('Shift+Enter — новая строка')}>{tr('Enter — отправить')}</span>
          {actions}
        </div>
      </form>
    </div>
  )
}

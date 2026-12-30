import { tr } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import type { RejectReason } from '../types'

export const REJECT_REASONS: { id: RejectReason; label: string }[] = [
  { id: 'requirements', label: tr('Не выполнены обязательные требования') },
  { id: 'experience', label: tr('Недостаточно опыта для задач') },
  { id: 'conditions', label: tr('Не подходят условия работы') },
  { id: 'declined', label: tr('Кандидат сам отказался') },
  { id: 'other', label: tr('Другое') },
]

// Подтверждение отказа с причиной. Причины — фиксированный список без защищённых характеристик;
// причина и комментарий попадают в журнал действий.
export function RejectDialog({ name, onConfirm, onCancel }: {
  name: string; onConfirm: (reason: RejectReason, comment: string) => void; onCancel: () => void
}) {
  const [reason, setReason] = useState<RejectReason | null>(null)
  const [comment, setComment] = useState('')
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onCancel() } }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [onCancel])
  const submit = (e: React.FormEvent) => { e.preventDefault(); if (reason) onConfirm(reason, comment.trim()) }

  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="rej-title" onClick={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <form className="wizard-card narrow" onSubmit={submit}>
        <header className="wizard-head"><h1 id="rej-title">{tr`Отказ: ${name}`}</h1></header>
        <div className="wizard-body stack-s">
          <p className="muted small" style={{ margin: 0 }}>{tr('Причина нужна для журнала и отчётов. Кандидату ничего не отправляется.')}</p>
          <fieldset className="reasons">
            <legend className="sr-only">{tr('Причина отказа')}</legend>
            {REJECT_REASONS.map((r, i) => (
              <label key={r.id} className={reason === r.id ? 'reason on' : 'reason'}>
                <input ref={i === 0 ? first : undefined} type="radio" name="reason" value={r.id}
                  checked={reason === r.id} onChange={() => setReason(r.id)} />
                {r.label}
              </label>
            ))}
          </fieldset>
          <label className="stack-s small">{tr('Комментарий (необязательно)')}
            <textarea rows={2} maxLength={300} value={comment} onChange={(e) => setComment(e.target.value)}
              placeholder={tr('Например: нет опыта с высокой нагрузкой')} />
          </label>
        </div>
        <footer className="wizard-foot">
          <button type="submit" className="btn danger" disabled={!reason}>{tr('Подтвердить отказ')}</button>
          <button type="button" className="btn" onClick={onCancel}>{tr('Отмена')}</button>
        </footer>
      </form>
    </div>
  )
}

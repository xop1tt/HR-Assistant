import { useEffect, useRef, useState } from 'react'
import type { CandidateDetail } from '../types'
import { Icon } from './Icon'
import { useLocal } from '../ui'
import { ResumeChat } from './ResumeChat'

const PII_LABEL: Record<string, string> = {
  name: 'ФИО', email: 'email', url: 'ссылки', contact: 'контакты', phone: 'телефон',
  birth_date: 'дата рождения', personal: 'личные данные', age: 'возраст',
}

type Mark = { id: string; start: number; end: number; status: string; n: number }

// Правая панель досье: чат с моделью по этому резюме и обезличенный текст, который видела модель,
// с подсветкой цитат-оснований. Нажатие на сноску в досье открывает текст и прокручивает к цитате.
export function EvidencePane({ cand, order, active, onActivate, onClose }: {
  cand: CandidateDetail; order: string[]; active: string | null
  onActivate: (requirementId: string | null) => void; onClose: () => void
}) {
  const local = useLocal()
  const [tab, setTab] = useState<'chat' | 'text'>('chat')
  useEffect(() => { if (active) setTab('text') }, [active])
  const activeRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [active, cand.id, tab])

  const removed = Object.entries(cand.removed_personal_data ?? {}).filter(([, n]) => n > 0)
  const text = cand.anonymized_text ?? ''
  const activeCheck = cand.analysis?.result.requirements.find((c) => c.requirement_id === active)
  const statuses = new Map((cand.analysis?.result.requirements ?? []).map((c) => [c.requirement_id, c.status]))
  const marks: Mark[] = Object.entries(cand.evidence_spans ?? {})
    .map(([id, [start, end]]) => ({ id, start, end, status: statuses.get(id) ?? 'unknown', n: order.indexOf(id) + 1 }))
    .filter((m) => m.start >= 0 && m.end <= text.length && m.start < m.end)
    .sort((a, b) => a.start - b.start || b.end - a.end)

  // Пересекающиеся цитаты не вкладываем друг в друга: побеждает начавшаяся раньше,
  // но выбранная сноска всегда показывается целиком.
  const chosen: Mark[] = []
  const act = marks.find((m) => m.id === active)
  for (const m of marks) {
    if (act && m !== act && m.start < act.end && act.start < m.end) continue
    const last = chosen[chosen.length - 1]
    if (last && m.start < last.end) { if (m === act) chosen[chosen.length - 1] = m; continue }
    chosen.push(m)
  }

  const parts: React.ReactNode[] = []
  let pos = 0
  chosen.forEach((m) => {
    if (m.start > pos) parts.push(text.slice(pos, m.start))
    const on = m.id === active
    parts.push(
      <mark key={m.id} ref={on ? (el) => { activeRef.current = el } : undefined}
        className={`ev ev-${m.status}${on ? ' on' : ''}`} title={m.n ? `Основание ${m.n}` : undefined}
        onClick={() => onActivate(on ? null : m.id)}>
        {text.slice(m.start, m.end)}{m.n > 0 && <sup>{m.n}</sup>}
      </mark>,
    )
    pos = m.end
  })
  if (pos < text.length) parts.push(text.slice(pos))
  if (!act) activeRef.current = null

  return (
    <aside className="evidence" aria-label="Резюме">
      <div className="evidence-head">
        <div role="tablist" aria-label="Панель резюме" className="tabs ev-tabs">
          <button role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'tab on' : 'tab'} onClick={() => setTab('chat')}>Чат с ИИ</button>
          <button role="tab" aria-selected={tab === 'text'} className={tab === 'text' ? 'tab on' : 'tab'} onClick={() => setTab('text')}>Текст резюме</button>
        </div>
        <button className="icon-btn" aria-label="Скрыть панель резюме" onClick={onClose}><Icon name="panel" /></button>
      </div>
      {tab === 'chat' ? <ResumeChat cand={cand} /> : <div className="scroll stack-s">
        {active && act && <div className="small b">Основание {act.n} в резюме</div>}
        <div className="small muted row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Icon name="lock" />Этот текст получила модель. Исходный файл хранится {local ? 'на этом компьютере' : 'на сервере компании'} и в модель не отправляется.</div>
        {removed.length > 0 && <div className="pii">{removed.map(([k, n]) => <span key={k}>{PII_LABEL[k] ?? k}: {n}</span>)}</div>}
        {active && !act && (activeCheck && activeCheck.status !== 'unknown' && activeCheck.evidence
          ? <div className="small tag-mid-fg">Эту цитату не удалось найти в тексте резюме дословно.</div>
          : <div className="small muted">По этому требованию в резюме нет данных, поэтому цитаты нет.</div>)}
        {text
          ? <div className="cv-text">{parts}</div>
          : <p className="muted">{cand.status === 'error' ? 'Текст не извлечён.' : 'Текст ещё не готов.'}</p>}
      </div>}
    </aside>
  )
}

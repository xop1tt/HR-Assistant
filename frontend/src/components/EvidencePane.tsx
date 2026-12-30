import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useRef, useState } from 'react'
import type { CandidateDetail, RequirementCheck } from '../types'
import { Icon } from './Icon'
import { ResumeChat } from './ResumeChat'

const PII_LABEL: Record<string, string> = {
  name: tr('ФИО'), email: 'email', url: tr('ссылки'), contact: tr('контакты'), phone: tr('телефон'),
  birth_date: tr('дата рождения'), personal: tr('личные данные'), age: tr('возраст'),
}

type Mark = { id: string; start: number; end: number; status: string; n: number }

// Цитаты-основания в тексте резюме: по порядку, без тех, что не попадают в текст.
function marksOf(cand: CandidateDetail, order: string[]): Mark[] {
  const length = (cand.anonymized_text ?? '').length
  const statuses = new Map(cand.analysis?.result.requirements.map((c) => [c.requirement_id, c.status]))
  return Object.entries(cand.evidence_spans ?? {})
    .map(([id, [start, end]]) => ({ id, start, end, status: statuses.get(id) ?? 'unknown', n: order.indexOf(id) + 1 }))
    .filter((m) => m.start >= 0 && m.end <= length && m.start < m.end)
    .toSorted((a, b) => a.start - b.start || b.end - a.end)
}

// Пересекающиеся цитаты не вкладываем друг в друга: побеждает начавшаяся раньше,
// но выбранная сноска всегда показывается целиком.
function withoutOverlap(marks: Mark[], act: Mark | undefined): Mark[] {
  const chosen: Mark[] = []
  for (const m of marks) {
    if (act && m !== act && m.start < act.end && act.start < m.end) continue
    const last = chosen.at(-1)
    if (!last || m.start >= last.end) chosen.push(m)
    else if (m === act) chosen[chosen.length - 1] = m
  }
  return chosen
}

function NoQuote({ check }: { check: RequirementCheck | undefined }) {
  return check?.evidence && check.status !== 'unknown'
    ? <div className="small tag-mid-fg">{tr('Эту цитату не удалось найти в тексте резюме дословно.')}</div>
    : <div className="small muted">{tr('По этому требованию в резюме нет данных, поэтому цитаты нет.')}</div>
}

// Правая панель досье: чат с моделью по этому резюме и обезличенный текст, который видела модель,
// с подсветкой цитат-оснований. Нажатие на сноску в досье открывает текст и прокручивает к цитате.
export function EvidencePane({ cand, order, active, onActivate, onClose }: {
  cand: CandidateDetail; order: string[]; active: string | null
  onActivate: (requirementId: string | null) => void; onClose: () => void
}) {
  const [tab, setTab] = useState<'chat' | 'text'>('chat')
  useEffect(() => { if (active) setTab('text') }, [active])
  const activeRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [active, cand.id, tab])

  const removed = Object.entries(cand.removed_personal_data ?? {}).filter(([, n]) => n > 0)
  const text = cand.anonymized_text ?? ''
  const marks = marksOf(cand, order)
  const act = marks.find((m) => m.id === active)
  const chosen = withoutOverlap(marks, act)

  const parts: React.ReactNode[] = []
  let pos = 0
  chosen.forEach((m) => {
    if (m.start > pos) parts.push(text.slice(pos, m.start))
    const on = m.id === active
    parts.push(
      <mark key={m.id} ref={on ? (el) => { activeRef.current = el } : undefined}
        className={`ev ev-${m.status}${on ? ' on' : ''}`} title={m.n ? tr`Основание ${m.n}` : undefined}
        onClick={() => onActivate(on ? null : m.id)}>
        {text.slice(m.start, m.end)}{m.n > 0 && <sup>{m.n}</sup>}
      </mark>,
    )
    pos = m.end
  })
  if (pos < text.length) parts.push(text.slice(pos))
  if (!act) activeRef.current = null

  return (
    <aside className="evidence" aria-label={tr('Резюме')}>
      <div className="evidence-head">
        <div role="tablist" aria-label={tr('Панель резюме')} className="tabs ev-tabs">
          <button role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'tab on' : 'tab'} onClick={() => setTab('chat')}>{tr('Чат с ИИ')}</button>
          <button role="tab" aria-selected={tab === 'text'} className={tab === 'text' ? 'tab on' : 'tab'} onClick={() => setTab('text')}>{tr('Текст резюме')}</button>
        </div>
        <button className="icon-btn" aria-label={tr('Скрыть панель резюме')} onClick={onClose}><Icon name="panel" /></button>
      </div>
      {tab === 'chat' ? <ResumeChat cand={cand} /> : <div className="scroll stack-s">
        {active && act && <div className="small b">{tr`Основание ${act.n} в резюме`}</div>}
        <div className="small muted row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Icon name="lock" />{tr('Этот текст получила модель.')}<Info about={tr('Что видит нейросеть')} text={HELP.privacy} /></div>
        {removed.length > 0 && <div className="pii">{removed.map(([k, n]) => <span key={k}>{PII_LABEL[k] ?? k}: {n}</span>)}</div>}
        {active && !act && <NoQuote check={cand.analysis?.result.requirements.find((c) => c.requirement_id === active)} />}
        {text
          ? <div className="cv-text">{parts}</div>
          : <p className="muted">{cand.status === 'error' ? tr('Текст не извлечён.') : tr('Текст ещё не готов.')}</p>}
      </div>}
    </aside>
  )
}

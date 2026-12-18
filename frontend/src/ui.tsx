import { createContext, useContext } from 'react'
import type { Decision, Recommendation, Status } from './types'

// Роль текущего пользователя: владелец видит действия, которые рекрутеру недоступны.
export const OwnerContext = createContext(false)
export const useOwner = () => useContext(OwnerContext)

export const REC: Record<Recommendation, { label: string; cls: string }> = {
  good: { label: 'рекомендован к интервью', cls: 'tag-good' },
  mid: { label: 'под вопросом', cls: 'tag-mid' },
  bad: { label: 'не рекомендован', cls: 'tag-bad' },
}

export const DECISION: Record<Decision, string> = {
  invite: 'пригласить на интервью', reserve: 'в резерв', reject: 'отказ',
}

export const STATUS_LABEL: Record<Status, string> = {
  yes: 'Подтверждено', claimed: 'Заявлено', no: 'Не соответствует', unknown: 'Нет данных в резюме', pending: 'Анализ не готов',
}

export const KIND_LABEL = { must: 'Обязательное', nice: 'Желательное' } as const

export function StatusIcon({ status }: { status: Status }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true } as const
  if (status === 'yes') return <svg {...common}><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
  if (status === 'no') return <svg {...common}><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
  // «Заявлено» — пустой кружок: навык назван, но не подтверждён фактами.
  if (status === 'claimed') return <svg {...common}><circle cx="8" cy="8" r="4.5" stroke="currentColor" strokeWidth="2" /></svg>
  if (status === 'pending') return <svg {...common}><circle cx="8" cy="8" r="2" fill="currentColor" /></svg>
  // «Нет данных» — нейтральная черта: отсутствие сведений не равно отсутствию навыка.
  return <svg {...common}><path d="M4 8h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
}

export function ScoreBar({ score }: { score: number }) {
  return <div className="bar" aria-hidden="true"><div style={{ width: `${score}%` }} /></div>
}

// Русское склонение по числу: plural(3, 'кандидат', 'кандидата', 'кандидатов') → «кандидата».
export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

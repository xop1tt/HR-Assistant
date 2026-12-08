import type { Decision, Recommendation, Status } from './types'

export const REC: Record<Recommendation, { label: string; cls: string }> = {
  good: { label: 'рекомендован к интервью', cls: 'tag-good' },
  mid: { label: 'под вопросом', cls: 'tag-mid' },
  bad: { label: 'не рекомендован', cls: 'tag-bad' },
}

export const DECISION: Record<Decision, string> = {
  invite: 'пригласить на интервью', reserve: 'в резерв', reject: 'отказ',
}

export const STATUS_LABEL: Record<Status, string> = {
  yes: 'Выполнено', no: 'Не выполнено', unknown: 'Не проверить по резюме', pending: 'Анализ не готов',
}

export const KIND_LABEL = { must: 'Обязательное', nice: 'Желательное' } as const

export function StatusIcon({ status }: { status: Status }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true } as const
  if (status === 'yes') return <svg {...common}><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
  if (status === 'no') return <svg {...common}><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
  if (status === 'pending') return <svg {...common}><circle cx="8" cy="8" r="2" fill="currentColor" /></svg>
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6.4 6.4a1.7 1.7 0 113 1.1c-.6.5-1.4.8-1.4 1.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.5" r="0.9" fill="currentColor" />
    </svg>
  )
}

export function ScoreBar({ score }: { score: number }) {
  return <div className="bar" aria-hidden="true"><div style={{ width: `${score}%` }} /></div>
}

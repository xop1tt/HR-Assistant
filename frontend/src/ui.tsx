import { tr } from './i18n'
import { createContext, useContext } from 'react'
import type { Decision, Recommendation, Status } from './types'

// Роль текущего пользователя: владелец видит действия, которые рекрутеру недоступны.
export const OwnerContext = createContext(false)
export const useOwner = () => useContext(OwnerContext)

// Работа на этом компьютере (локальный движок): тексты про «сервер компании» и «организацию» там не к месту.
export const LocalContext = createContext(false)
export const useLocal = () => useContext(LocalContext)

/** Почему ИИ дал такую рекомендацию: правило из backend (analysis.score) — обязательные требования и пороги 75/50. */
export function recReason(rec: Recommendation, score: number, failedMust: string[]): string {
  if (rec === 'bad') {
    return failedMust.length
      ? tr`Не выполнено обязательное: ${failedMust.map((t) => `«${t}»`).join(', ')}. Тогда балл не важен.`
      : tr`Балл ${score} ниже 50.`
  }
  if (rec === 'mid') return tr`Балл ${score}: от 50 до 74. Обязательные требования не нарушены, но многое не подтверждено.`
  return tr`Балл ${score}: от 75, обязательные требования не нарушены.`
}

export const REC: Record<Recommendation, { label: string; cls: string }> = {
  good: { label: tr('рекомендован к интервью'), cls: 'tag-good' },
  mid: { label: tr('под вопросом'), cls: 'tag-mid' },
  bad: { label: tr('не рекомендован'), cls: 'tag-bad' },
}

export const DECISION: Record<Decision, string> = {
  invite: tr('пригласить на интервью'), reserve: tr('в резерв'), reject: tr('отказ'),
}

export const STATUS_LABEL: Record<Status, string> = {
  yes: tr('Подтверждено'), claimed: tr('Заявлено'), no: tr('Не соответствует'), unknown: tr('Нет данных в резюме'), pending: tr('Анализ не готов'),
}

export const KIND_LABEL = { must: tr('Обязательное'), nice: tr('Желательное') } as const

/** Имя для показа. Если имя в резюме не распозналось, сервер подставляет имя файла: его показываем, только когда
 *  оно само похоже на имя человека («Иванов Иван.pdf»), иначе — понятную заглушку. */
export function candName(c: { display_name: string; file_name: string }): string {
  const name = c.display_name.trim()
  if (name && name !== c.file_name.replace(/\.[^.]*$/, '').trim()) return name
  return /^\p{Lu}[\p{L}'’-]+(\s+\p{Lu}[\p{L}.'’-]*){1,3}$/u.test(name) ? name : NO_NAME
}
export const NO_NAME = tr('Имя не указано')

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

export { plural } from './i18n'

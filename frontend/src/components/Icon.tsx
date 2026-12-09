// Набор контурных иконок интерфейса (24×24, обводка 1,7 px).
const PATHS = {
  brief: 'M3 7h18v13H3zM8 7V4h8v3M3 12h18',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 3.5a4 4 0 010 7.5M22 21c0-3-2-5-4-5.6',
  cols: 'M4 4h6v16H4zM14 4h6v16h-6z',
  chart: 'M5 20V11M11 20V5M17 20v-6M3 20h18',
  org: 'M4 21V6l8-3 8 3v15M9 21v-5h6v5M8 9h2M14 9h2M8 12.5h2M14 12.5h2',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4M6 10l6-6 6 6M4 20h16',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  panel: 'M3 4h18v16H3zM15 4v16',
  collapse: 'M15 6l-6 6 6 6',
  expand: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  alert: 'M12 3l10 18H2zM12 10v4M12 17.5v.01',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 018 0v4',
  // Стопка карточек: разбор кандидатов по одному.
  triage: 'M7 4h10v13H7zM4 8v12h12',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8',
  // Чип: настройки ИИ.
  chip: 'M7 7h10v10H7zM10 10h4v4h-4zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  // Шестерёнка: настройки.
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name }: { name: IconName }) {
  return <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
}

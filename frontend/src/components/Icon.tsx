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
  sidebar: 'M3 4h18v16H3zM9 4v16',
  updown: 'M8 9l4-4 4 4M8 15l4 4 4-4',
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
  // Кошелёк: бюджеты и лимиты.
  wallet: 'M3 7h16a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2zM3 7l12-4v4M16.5 13.5h.01',
  // Вопрос в круге: помощь.
  help: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.2 9.3a2.8 2.8 0 115 1.7c-.9.9-2.2 1.4-2.2 2.8M12 17v.01',
  // Шестерёнка: настройки.
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
  home: 'M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
  bell: 'M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5a2 2 0 004 0',
  palette: 'M12 3a9 9 0 100 18c1.2 0 1.6-.9 1.2-1.8-.5-1-.1-2.2 1.2-2.2H17a4 4 0 004-4c0-5-4-10-9-10zM7.5 11h.01M10 7.5h.01M14.5 7.5h.01',
  shield: 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6zM9 12l2 2 4-4',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  pulse: 'M3 12h4l2-6 4 12 2-6h6',
  db: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  monitor: 'M3 4h18v12H3zM8 20h8M12 16v4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6L6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  code: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  edit: 'M4 20h4l11-11-4-4L4 16zM13 7l4 4',
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  download: 'M12 4v12M6 10l6 6 6-6M4 20h16',
  // Стрелка из квадрата: откроется в браузере.
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name }: { name: IconName }) {
  return <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
}

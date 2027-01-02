import type { Need } from './access'
import type { Route, SettingsSection } from './router'
import { tr } from './i18n'

// Куда ведут ссылки из ответов «Помощи»: [[имя|текст]]. Имя настройки — то же, что у неё в коде:
// anchor у SetRow и SetGroup или data-set у обычного элемента. Совпадение проверяет scripts/check-i18n.mjs.
//
// orElse — для настроек, которые видны не всегда: если строки сейчас нет, подсветится соседняя,
// а сообщение объяснит, как увидеть нужную.
export type Target = { section: SettingsSection; needs?: Need[]; orElse?: { anchor: string; why: string } }

const BG = { anchor: 'background', why: tr('Эта настройка появится, когда вы выберете фон: изображение, цвет или градиент.') }
const UPD = { anchor: 'updates', why: tr('Обновлениями на этом компьютере управляет администратор компании, поэтому настройки здесь нет.') }

export const TARGETS: Record<string, Target> = {
  theme: { section: 'appearance' },
  language: { section: 'appearance' },
  preset: { section: 'appearance' },
  accent: { section: 'appearance' },
  background: { section: 'appearance' },
  dim: { section: 'appearance', orElse: BG },
  opacity: { section: 'appearance', orElse: BG },
  blur: { section: 'appearance', orElse: BG },
  font: { section: 'appearance' },
  contrast: { section: 'appearance' },
  motion: { section: 'appearance' },
  'look-reset': { section: 'appearance' },

  photo: { section: 'account' },
  name: { section: 'account' },
  login: { section: 'account', needs: ['local'] },
  password: { section: 'account' },
  'two-factor': { section: 'account' },
  'logout-all': { section: 'account', needs: ['server'] },
  recovery: { section: 'account', needs: ['local'] },

  mode: { section: 'app' },
  'server-url': { section: 'app', orElse: { anchor: 'mode', why: tr('Поле адреса появится, когда вы выберете «Сервер компании».') } },

  providers: { section: 'ai' },
  policy: { section: 'ai' },
  models: { section: 'ai' },
  budget: { section: 'ai-limits' },
  'budget-warn': { section: 'ai-limits' },
  'daily-limit': { section: 'ai-limits' },
  prices: { section: 'ai-limits', orElse: { anchor: 'budget', why: tr('Таблица цен появится, когда вы подключите ИИ и выберете модели.') } },

  sources: { section: 'sources' },
  'source-apps': { section: 'sources' },

  members: { section: 'users' },
  invite: { section: 'users' },
  'add-user': { section: 'users' },

  idle: { section: 'security' },
  'pw-length': { section: 'security' },
  'pw-classes': { section: 'security' },
  'pw-age': { section: 'security' },
  signup: { section: 'security' },
  domains: { section: 'security', orElse: { anchor: 'signup', why: tr('Список доменов появится, когда вы разрешите сотрудникам регистрироваться самим.') } },

  retention: { section: 'data' },
  audit: { section: 'data' },
  transfer: { section: 'transfer' },

  updates: { section: 'updates' },
  'auto-download': { section: 'updates', orElse: UPD },
  'check-on-start': { section: 'updates', orElse: UPD },
  'auto-install': { section: 'updates', orElse: UPD },
  crash: { section: 'support' },
  logs: { section: 'support', needs: ['desktop'], orElse: { anchor: 'crash', why: tr('В этой версии программы кнопки журналов нет. Обновите программу.') } },
}

/** Разделы программы, куда тоже можно перейти из ответа: [[page:reports|Отчёты]]. */
export const PAGES: Record<string, Route> = {
  today: { page: 'today' }, vacancies: { page: 'vacancies' }, candidates: { page: 'candidates' }, reports: { page: 'reports' },
}

export const WHY: Record<Need, string> = {
  owner: tr('Это настраивает владелец. Если нужно что-то изменить, попросите его.'),
  server: tr('Эта настройка есть, только когда программа работает с сервером компании.'),
  local: tr('Эта настройка есть, только когда программа работает на одном компьютере, без сервера.'),
  desktop: tr('Эта настройка есть только в программе для Windows, а сейчас она открыта в браузере.'),
}

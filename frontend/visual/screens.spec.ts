import { AxeBuilder } from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import type { server as Server } from '../tests/support/server'

declare global {
  interface Window { hraServer: Promise<typeof Server> }
}

// Главные экраны в обеих темах. Снимок уходит в Argos: он показывает в PR, что сдвинулось.
// Здесь же axe ищет нарушения доступности, которые видно только на отрисованной странице (контраст, подписи, роли).

// То же время, что в данных tests/support/data.ts (NOW): «сегодня» и сроки на снимках не меняются.
const NOW = '2026-06-15T09:00:00Z'

type Screen = {
  name: string; hash: string; ready: string
  /** Учётная запись с включённым двухфакторным входом: уже внутри или ещё на экране входа. */
  twoFactor?: 'in' | 'out'
  /** Сотрудник просит вернуть доступ. */
  access?: boolean
  /** Что нажать, чтобы попасть на экран. */
  act?: (page: Page) => Promise<void>
}

// Пароль поддельного сервера случайный и живёт на странице.
const password = (page: Page) => page.evaluate(async () => {
  const data = '/tests/support/data.ts'
  return ((await import(data)) as { PASSWORD: string }).PASSWORD
})
const showQr = async (page: Page) => {
  const row = page.locator('[data-set="two-factor"]')
  await row.getByRole('button', { name: 'Включить' }).click()
  await row.getByLabel('Текущий пароль').fill(await password(page))
  await row.getByRole('button', { name: 'Продолжить' }).click()
  await row.getByAltText('QR-код для приложения с кодами').scrollIntoViewIfNeeded()
}

const SCREENS: Screen[] = [
  { name: 'today', hash: '#/', ready: 'Ждут решения 3 кандидата' },
  { name: 'vacancies', hash: '#/vacancies', ready: 'Бухгалтер' },
  { name: 'vacancy', hash: '#/v/v1', ready: 'Мария Соколова' },
  { name: 'vacancy-overview', hash: '#/v/v1/overview', ready: 'Знание CRM' },
  { name: 'dossier', hash: '#/v/v1/c/c1', ready: 'Не сходятся даты' },
  { name: 'triage', hash: '#/v/v1/triage/c1', ready: 'Иван Петров' },
  { name: 'matrix', hash: '#/v/v1/compare', ready: 'Олег Дубов' },
  { name: 'compare', hash: '#/v/v1/compare/c1,c2', ready: 'Мария Соколова' },
  { name: 'reports', hash: '#/reports', ready: 'GigaChat-2-Max' },
  { name: 'settings-appearance', hash: '#/settings/appearance', ready: 'Внешний вид' },
  { name: 'settings-ai', hash: '#/settings/ai', ready: 'YandexGPT' },
  { name: 'settings-users', hash: '#/settings/users', ready: 'novy@romashka.test' },
  { name: 'settings-account', hash: '#/settings/account', ready: 'Резервных кодов осталось', twoFactor: 'in' },
  { name: 'two-factor-qr', hash: '#/settings/account', ready: 'Выключен. После пароля', act: showQr },
  { name: 'two-factor-backup', hash: '#/settings/account', ready: 'Выключен. После пароля', act: async (page) => {
    await showQr(page)
    await page.getByLabel('Код из приложения').fill('246810')
    await page.locator('[data-set="two-factor"]').getByRole('button', { name: 'Включить' }).click()
    await page.getByRole('list', { name: 'Резервные коды' }).scrollIntoViewIfNeeded()
  } },
  { name: 'forgot', hash: '#/', ready: 'Вход', twoFactor: 'out', act: async (page) => {
    await page.getByRole('button', { name: 'Не могу войти' }).click()
    await page.getByLabel('Рабочий email').fill('petr@romashka.test')
  } },
  { name: 'reset-password', hash: '#/reset/tok-456', ready: 'Ваш логин', twoFactor: 'out' },
  { name: 'access-request', hash: '#/settings/users', ready: 'Просят вернуть доступ', access: true, act: async (page) => {
    await page.getByRole('button', { name: 'Выдать ссылку' }).click()
  } },
  { name: 'two-factor-login', hash: '#/', ready: 'Вход', twoFactor: 'out', act: async (page) => {
    await page.getByLabel('Email').fill('anna@romashka.test')
    await page.getByLabel('Пароль').fill(await password(page))
    await page.getByRole('button', { name: 'Войти' }).click()
    await page.getByLabel('Код из приложения').fill('246 810')
  } },
]

// Что axe нашёл при первом запуске. Любое другое нарушение роняет проверку; исправили место — удалите строку.
const KNOWN_EVERYWHERE = [
  // aria-label не повторяет видимую надпись: голосовое управление не находит кнопку по ней.
  'label-content-name-mismatch: .search-btn', 'label-content-name-mismatch: .me-btn',
]
// Белый текст на голубом акценте и ссылка на цветной плашке: контраст ниже 4,5.
// «Файл резюме» (link-in-text-block) отличается от соседнего текста только цветом.
const FILE_LINK = 'link-in-text-block: a[href$="file"]'
// Инициалы вместо фото в меню: тот же белый текст на акценте.
const ME = 'color-contrast: .me-btn > .avatar[aria-hidden="true"]'
const KNOWN: Record<string, string[]> = {
  'today-dark': ['color-contrast: .primary'],
  'vacancies-dark': ['color-contrast: .btn'],
  'vacancy-dark': ['color-contrast: .primary', 'color-contrast: .stale-box > .btn-link', 'color-contrast: a'],
  'vacancy-light': ['color-contrast: a'],
  'vacancy-overview-dark': ['color-contrast: .primary', 'color-contrast: .stale-box > .btn-link'],
  'dossier-dark': [FILE_LINK],
  'dossier-light': [FILE_LINK],
  'triage-dark': ['color-contrast: .no-print.row > .primary.btn', FILE_LINK],
  'triage-light': [FILE_LINK],
  'settings-account-dark': [ME, 'color-contrast: .big'],
  'two-factor-qr-dark': [ME, 'color-contrast: .primary.btn[type="submit"]'],
  'two-factor-backup-dark': [ME],
  'two-factor-login-dark': ['color-contrast: .btn'],
  'forgot-dark': ['color-contrast: .btn'],
  'reset-password-dark': ['color-contrast: .btn'],
  'access-request-dark': [ME],
  'settings-ai-dark': ['color-contrast: .row > .primary.btn'],
  'settings-users-dark': ['color-contrast: form[data-set="invite"] > .req-edit > .primary.btn[type="submit"]',
    'color-contrast: form[data-set="add-user"] > .req-edit > .primary.btn[type="submit"]'],
}

async function violations(page: Page, screen: string, theme: string): Promise<string[]> {
  const known = new Set([...KNOWN_EVERYWHERE, ...(theme === 'dark' ? ['color-contrast: .avatar'] : []), ...(KNOWN[`${screen}-${theme}`] ?? [])])
  const found = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  return found.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`)).filter((x) => !known.has(x))
}

async function open(page: Page, { hash, twoFactor, access }: Screen, theme: 'dark' | 'light') {
  await page.context().addCookies([{ name: 'hra_theme', value: theme, url: 'http://localhost:4173' }])
  await page.clock.setFixedTime(NOW)
  // Сервер работает прямо на странице: Vite отдаёт его модуль, а запросы к /api до сети не доходят.
  await page.addInitScript(({ t, second, asked }) => {
    const real = window.fetch
    const module = '/tests/support/server.ts'
    window.hraServer = import(module).then((m: { server: typeof Server }) => {
      const { db } = m.server
      db.prefs.appearance.theme = t
      if (second) {
        db.owner.two_factor = true
        db.twoFactor = { enabled: true, enabled_at: '2026-06-01T09:00:00Z', backup_codes_left: 9, available: true }
      }
      if (second === 'out') { db.user = null; db.authConfig.mail_reset = true }
      if (asked) Object.assign(db.users[1] ?? {}, { two_factor: true, access_requested_at: '2026-06-15T08:40:00Z', access_lost_second_step: true })
      return m.server
    })
    window.fetch = async (input, init) => String(input).startsWith('/api/') ? (await window.hraServer).fetch(input, init) : real(input, init)
  }, { t: theme, second: twoFactor, asked: access })
  await page.goto(`/${hash}`)
}

for (const theme of ['dark', 'light'] as const) {
  for (const s of SCREENS) {
    test(`${s.name} (${theme})`, async ({ page }) => {
      await open(page, s, theme)
      await expect(page.getByText(s.ready).filter({ visible: true }).first()).toBeVisible()
      await s.act?.(page)
      await page.waitForLoadState('networkidle')
      await page.screenshot({ path: `out/screens/${s.name}-${theme}.png`, animations: 'disabled', caret: 'hide' })
      expect(await violations(page, s.name, theme)).toEqual([])
      expect(await page.evaluate(async () => (await window.hraServer).unexpected)).toEqual([])
    })
  }
}

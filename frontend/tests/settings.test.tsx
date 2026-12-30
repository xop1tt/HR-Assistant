import { act, fireEvent, render as mount, screen, waitFor, within } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Avatar } from '../src/components/Account'
import { answer, at, button, choose, heading, openApp, press, toast } from './support/app'
import { member, PASSWORD } from './support/data'
import { media, page } from './support/setup'
import { reply, server } from './support/server'
import { must } from './support/must'
import { noop } from '../src/noop'

const LIGHT = '(prefers-color-scheme: light)'
const root = document.documentElement
const css = (name: string) => root.style.getPropertyValue(name)
const saved = async () => { await waitFor(() => expect(screen.queryByRole('region', { name: 'Несохранённые изменения' })).toBeNull()) }
const save = async (user: Awaited<ReturnType<typeof openApp>>['user']) => { await press(user, 'Сохранить'); await saved() }

describe('окно настроек', () => {
  it('открывается поверх страницы и возвращает на неё', async () => {
    const { user } = await openApp('#/v/v1')
    await heading(/^Менеджер по продажам/)
    window.location.hash = '#/settings'
    await screen.findByRole('dialog', { name: 'Настройки' })
    expect(document.getElementById('main')).toHaveAttribute('inert')
    await press(user, 'Закрыть настройки')
    await at('#/v/v1')
  })
  it('рекрутер не видит разделы владельца', async () => {
    server.db.owner.role = 'recruiter'
    await openApp('#/settings')
    const nav = await screen.findByRole('navigation', { name: 'Разделы настроек' })
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(['Учётная запись', 'Внешний вид', 'Помощь', 'О программе'])
  })
  it('несохранённое не даёт уйти, пока его не сохранят или не сбросят', async () => {
    const { user } = await openApp('#/settings/data')
    const days = await screen.findByLabelText('Срок хранения, дней')
    await waitFor(() => expect(days).toHaveValue(180))
    await user.clear(days)
    await user.type(days, '30')
    await press(user, 'Внешний вид')
    expect(await screen.findByText('Сначала сохраните или сбросьте изменения')).toBeInTheDocument()
    expect(window.location.hash).toBe('#/settings/data')
    // «Назад» в браузере тоже не уводит.
    window.location.hash = '#/reports'
    await at('#/settings/data')
    const leave = new Event('beforeunload', { cancelable: true })
    act(() => { window.dispatchEvent(leave) })
    expect(leave.defaultPrevented).toBe(true)
    await press(user, 'Сбросить')
    expect(days).toHaveValue(180)
    await press(user, 'Внешний вид')
    await at('#/settings/appearance')
  })
  it('ошибка сохранения видна в плашке, черновик остаётся', async () => {
    server.on('PATCH /organization', () => reply(500, 'База занята'))
    const { user } = await openApp('#/settings/data')
    const days = await screen.findByLabelText('Срок хранения, дней')
    await waitFor(() => expect(days).toHaveValue(180))
    await user.clear(days)
    await press(user, 'Сохранить')
    expect(await screen.findByText('Укажите срок хранения в днях; 0 — не удалять.')).toBeVisible()
    await user.type(days, '90{Enter}')
    expect(await screen.findByText('База занята')).toBeVisible()
    server.on('PATCH /organization', (c) => Object.assign(server.db.organization, c.body))
    await save(user)
    expect(server.db.organization.retention_days).toBe(90)
  })
})

describe('журнал и хранение', () => {
  it('предупреждает о скором удалении, журнал читается по-русски', async () => {
    await openApp('#/settings/data')
    expect(await screen.findByText(/В ближайшие 7 дней будут удалены 3 кандидата/)).toBeVisible()
    expect(await screen.findByText('Решение по кандидату (недостаточно опыта для задач: мало сделок)')).toBeVisible()
    expect(screen.getByText('petr@romashka.test')).toBeVisible()
  })
  it('выгрузка за период; перепутанные даты не дают её скачать', async () => {
    await openApp('#/settings/data')
    fireEvent.change(await screen.findByLabelText('Начало периода'), { target: { value: '2026-01-01' } })
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-02-01' } })
    expect(screen.getByRole('link', { name: 'Скачать CSV' })).toHaveAttribute('href', '/api/audit/export?date_from=2026-01-01&date_to=2026-02-01')
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2025-02-01' } })
    expect(screen.getByText('Начало позже конца')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Скачать CSV' })).toBeNull()
  })
  it('на своём компьютере столбца «Кто» нет; ошибка загрузки видна', async () => {
    server.db.owner.local_mode = true
    server.on('GET /audit', () => reply(500, 'Журнал недоступен'))
    await openApp('#/settings/data')
    expect(await screen.findByRole('alert')).toHaveTextContent('Журнал недоступен')
    expect(screen.queryByRole('columnheader', { name: 'Кто' })).toBeNull()
  })
})

describe('внешний вид', () => {
  it('виден сразу, а сохраняется кнопкой; сброс возвращает прежний', async () => {
    const { user } = await openApp('#/settings/appearance')
    await user.click(await screen.findByRole('radio', { name: 'Светлая' }))
    expect(root.dataset.theme).toBe('light')
    await press(user, 'Сбросить')
    expect(root.dataset.theme).toBeUndefined()
    expect(server.calls('PUT /me/prefs')).toHaveLength(0)

    await user.click(screen.getByRole('radio', { name: 'Тёмная' }))
    await user.keyboard('{ArrowRight}')
    media.set(LIGHT, true)
    await waitFor(() => expect(root.dataset.theme).toBe('light'))
    media.set(LIGHT, false)
    await waitFor(() => expect(root.dataset.theme).toBeUndefined())
    await save(user)
    expect(server.sent('PUT /me/prefs')).toMatchObject({ appearance: { theme: 'system' } })
    expect(document.cookie).toContain('hra_theme=system')
  })
  it('размер, контраст, анимации, акцент', async () => {
    const { user } = await openApp('#/settings/appearance')
    await user.click(await screen.findByRole('radio', { name: '120%' }))
    await user.click(screen.getByRole('switch', { name: 'Повышенный контраст текста и границ' }))
    await user.click(screen.getByRole('switch', { name: 'Без анимаций' }))
    await press(user, 'Цвет #E3B04B')
    expect(css('--fs')).toBe('1.2')
    expect(root).toHaveClass('hi-contrast', 'reduce-motion')
    expect(css('--accent')).toBe('#E3B04B')
    expect(css('--on-accent')).toBe('#0B0E1A') // на светлой кнопке текст тёмный
    const hex = screen.getByLabelText('Свой цвет: HEX')
    await user.clear(hex)
    await user.type(hex, '#12')
    expect(css('--accent')).toBe('#E3B04B') // недописанный цвет не применяется
    await user.type(hex, '3abc')
    expect(css('--accent')).toBe('#123ABC')
    expect(css('--on-accent')).toBe('#FFFFFF')
    fireEvent.change(screen.getByLabelText('Свой цвет: палитра'), { target: { value: '#ff0000' } })
    expect(css('--accent')).toBe('#FF0000')
    await press(user, 'Вернуть по умолчанию')
    await saved()
    expect(css('--accent')).toBe('#4C8DFF')
  })
  it('на светлой теме акцент темнеет, чтобы текст читался', async () => {
    server.db.prefs.appearance.theme = 'light'
    server.db.prefs.appearance.accent = '#6CB4EE'
    await openApp()
    await waitFor(() => expect(root.dataset.theme).toBe('light'))
    const channels = [1, 3, 5].map((i) => Number.parseInt(css('--accent').slice(i, i + 2), 16))
    expect(Math.max(...channels)).toBeLessThan(0xee)
  })
  it('фон: картинка, цвет, градиент и читаемость поверх него', async () => {
    const { user } = await openApp('#/settings/appearance')
    await user.click(await screen.findByRole('radio', { name: 'Изображение' }))
    expect(root).toHaveClass('has-bg')
    await press(user, 'Сияние')
    expect(css('--app-bg')).toContain('#134e4a')
    fireEvent.change(screen.getByRole('slider', { name: /^Затемнение фона/ }), { target: { value: '30' } })
    fireEvent.change(screen.getByRole('slider', { name: /^Непрозрачность панелей/ }), { target: { value: '70' } })
    await user.click(screen.getByRole('switch', { name: /Размывать фон/ }))
    expect(css('--dim')).toBe('0.3')
    expect(css('--card')).toBe('rgba(35, 35, 36, 0.7)')
    expect(root).toHaveClass('bg-blur')

    await user.click(screen.getByRole('radio', { name: 'Цвет' }))
    await press(user, 'Цвет #121826')
    expect(css('--app-bg')).toBe('#121826')

    await user.click(screen.getByRole('radio', { name: 'Градиент' }))
    await press(user, 'Градиент «Глубина»')
    expect(css('--app-bg')).toBe('linear-gradient(160deg, #0b1220, #13263d, #0d1a2b)')
    await press(user, 'Убрать цвет 3')
    await press(user, 'Добавить цвет')
    fireEvent.change(screen.getByLabelText('Цвет 1: палитра'), { target: { value: '#ffffff' } })
    fireEvent.change(screen.getByRole('slider', { name: /^Угол/ }), { target: { value: '90' } })
    expect(css('--app-bg')).toBe('linear-gradient(90deg, #FFFFFF, #13263d, #13263d)')
    await press(user, 'Вечерний')
    await user.click(screen.getByRole('radio', { name: 'Без фона' }))
    expect(css('--app-bg')).toBe('')
  })
  it('свои цвета фона на светлой теме светлеют', async () => {
    Object.assign(server.db.prefs.appearance, { theme: 'light', bg_mode: 'color', bg_color: '#101317' })
    await openApp()
    await waitFor(() => expect(css('--app-bg')).toBe('#dededf'))
  })
  it('своя картинка: загрузка, лимит размера и удаление', async () => {
    const { user } = await openApp('#/settings/appearance')
    await user.click(await screen.findByRole('radio', { name: 'Изображение' }))
    const input = must(document.querySelector<HTMLInputElement>('.appearance input[type=file]'))
    const big = new File(['x'], 'big.png', { type: 'image/png' })
    Object.defineProperty(big, 'size', { value: 16 * 1024 * 1024 })
    await user.upload(input, big)
    await toast('Картинка больше 15 МБ')
    expect(server.calls('PUT /me/background')).toHaveLength(0)
    await user.upload(input, new File(['x'], 'my.png', { type: 'image/png' }))
    await toast('Фон обновлён')
    expect(css('--app-bg')).toContain('/api/me/background?v=7')
    await press(user, 'Удалить свою картинку')
    await answer(user, 'Удалить свою картинку?', 'Удалить')
    await waitFor(() => expect(css('--app-bg')).not.toContain('/api/me/background'))
    server.on('PUT /me/background', () => reply(415, 'Это не картинка'))
    await user.upload(input, new File(['x'], 'x.png', { type: 'image/png' }))
    await toast('Это не картинка')
  })
  it('язык меняется после сохранения перезагрузкой', async () => {
    const { user } = await openApp('#/settings/appearance')
    await user.selectOptions(await screen.findByLabelText('Язык'), 'English')
    expect(page.reloads).toBe(0)
    await save(user)
    expect(page.reloads).toBe(1)
    expect(document.cookie).toContain('hra_lang=en')
  })
  it('язык учётной записи важнее языка браузера, но не выбранного на входе', async () => {
    server.db.prefs.appearance.language = 'en'
    const { unmount } = await openApp()
    await waitFor(() => expect(page.reloads).toBe(1))
    unmount()
    page.reloads = 0
    sessionStorage.setItem('hra_lang_picked', '1')
    await openApp()
    await waitFor(() => expect(server.sent('PUT /me/prefs')).toMatchObject({ appearance: { language: 'ru' } }))
    expect(page.reloads).toBe(0)
  })
})

describe('учётная запись', () => {
  it('имя меняется, логин на сервере — нет', async () => {
    const { user } = await openApp('#/settings/account')
    const name = await screen.findByLabelText('Имя')
    await user.clear(name)
    await user.type(name, 'Анна Белова{Enter}')
    await saved()
    expect(server.sent('PATCH /auth/me')).toEqual({ name: 'Анна Белова' })
    expect(screen.queryByLabelText('Логин')).toBeNull()
    await button('Учётная запись: Анна Белова')
  })
  it('выход на всех устройствах — после подтверждения', async () => {
    const { user } = await openApp('#/settings/account')
    await press(user, 'Выйти везде')
    await answer(user, 'Выйти на всех устройствах?', 'Отмена')
    expect(server.calls('POST /auth/logout-all')).toHaveLength(0)
    await press(user, 'Выйти везде')
    await answer(user, 'Выйти на всех устройствах?', 'Выйти везде')
    await heading('Вход')
  })
  it('смена логина на своём компьютере требует пароль', async () => {
    Object.assign(server.db.owner, { local_mode: true, email: 'anna' })
    const { user } = await openApp('#/settings/account')
    await user.type(await screen.findByLabelText('Логин'), '2')
    await press(user, 'Сохранить')
    expect(await screen.findByText('Чтобы сменить логин, введите текущий пароль.')).toBeVisible()
    await user.type(must(document.getElementById('acc-pw-cur')), PASSWORD)
    await save(user)
    expect(server.sent('PATCH /auth/me')).toEqual({ name: 'Анна Смирнова', login: 'anna2', current_password: PASSWORD })
    server.on('POST /auth/recovery-code', () => reply(403, 'Неверный пароль'))
    await user.type(screen.getByLabelText('Текущий пароль'), 'нет')
    await press(user, 'Выпустить новый код')
    expect(await screen.findByRole('alert')).toHaveTextContent('Неверный пароль')
    await press(user, 'Сменить пароль')
    await heading('Смена пароля')
  })
  it('фото, которое не загрузилось сразу, тоже уступает инициалам', () => {
    // Ошибка из кеша приходит раньше эффектов React: сброс по смене фото не должен её стереть.
    function Early() {
      useLayoutEffect(() => { document.querySelector('img.avatar')?.dispatchEvent(new Event('error')) }, [])
      return <Avatar user={{ ...server.db.owner, avatar_version: 2 }} />
    }
    mount(<Early />)
    expect(document.querySelector('.avatar')).toHaveTextContent('АС')
  })
  it('фото заменяется и убирается; битое — уступает инициалам', async () => {
    server.db.owner.avatar_version = 2
    const { user } = await openApp('#/settings/account')
    await button('Заменить фото')
    const photo = must(document.querySelector<HTMLImageElement>('.profile-head img'))
    expect(photo.src).toContain('/api/me/avatar?v=2')
    fireEvent.error(photo)
    expect(document.querySelector('.profile-head .avatar')).toHaveTextContent('АС')
    await user.upload(must(document.querySelector<HTMLInputElement>('.settings-content input[type=file]')), new File(['x'], 'a.png', { type: 'image/png' }))
    await waitFor(() => expect(document.querySelector<HTMLImageElement>('.profile-head img')?.src).toContain('v=3'))
    server.on('DELETE /me/avatar', () => reply(500, 'Не удалилось'))
    await press(user, 'Убрать')
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалилось')
  })
})

describe('пользователи', () => {
  it('приглашение по ссылке: создать, скопировать, отозвать', async () => {
    const { user } = await openApp('#/settings/users')
    await user.type(await screen.findByLabelText('Email приглашённого'), 'new@romashka.test')
    await user.selectOptions(screen.getByLabelText('Роль приглашённого'), 'Владелец')
    await press(user, 'Создать ссылку')
    const link = await screen.findByLabelText('Ссылка-приглашение')
    expect(link).toHaveValue('http://localhost:3000/#/invite/tok-123')
    expect(server.sent('POST /users/invites')).toEqual({ role: 'admin', email: 'new@romashka.test' })
    await press(user, 'Копировать')
    await button('Скопировано')
    expect(await navigator.clipboard.readText()).toContain('#/invite/tok-123')
    await user.click(must(screen.getAllByRole('button', { name: 'Отозвать' })[0]))
    await waitFor(() => expect(server.db.invites.map((i) => i.id)).toEqual(['i2']))
  })
  it('новый пользователь получает временный пароль, который виден один раз', async () => {
    const { user } = await openApp('#/settings/users')
    await user.type(await screen.findByLabelText('Email'), 'ivan@romashka.test')
    await user.type(screen.getByLabelText('Имя'), 'Иван')
    await press(user, 'Добавить')
    const box = await screen.findByText(/Пользователь ivan@romashka.test создан/)
    const { temporary_password: password } = server.sent('POST /users') as { temporary_password: string }
    expect(password).toMatch(/^Hr-[a-z0-9]{14}$/)
    expect(box).toHaveTextContent(password)
  })
  it('роль меняется черновиком, отключение — сразу', async () => {
    const { user } = await openApp('#/settings/users')
    const role = await screen.findByLabelText('Роль petr@romashka.test')
    await user.selectOptions(role, 'Владелец')
    await user.selectOptions(role, 'Рекрутер')
    await saved()
    await user.selectOptions(role, 'Владелец')
    await save(user)
    expect(server.sent('PATCH /users/petr')).toEqual({ role: 'admin' })
    await press(user, 'Отключить')
    await waitFor(() => expect(must(server.db.users.find((u) => u.id === 'petr')).is_active).toBe(false))
    expect(await screen.findByLabelText('Роль anna@romashka.test')).toBeDisabled()
  })
  it('чужие сеансы завершаются после подтверждения', async () => {
    const { user } = await openApp('#/settings/users')
    expect(await screen.findByText(/2 сеанса/)).toBeVisible()
    await press(user, 'Завершить')
    await answer(user, 'Завершить сеансы Сотрудник petr?', 'Завершить')
    await waitFor(() => expect(screen.queryByText(/2 сеанса/)).toBeNull())
  })
  it('заявка: роль применяется вместе с одобрением, отказ удаляет', async () => {
    server.db.users.push(member('q1', { signup_pending: true, is_active: false }), member('q2', { signup_pending: true, is_active: false }))
    const { user } = await openApp('#/settings/users')
    const requests = within(await screen.findByRole('region', { name: 'Заявки на доступ' }))
    await user.selectOptions(requests.getByLabelText('Роль q1@romashka.test'), 'Владелец')
    await user.click(must(requests.getAllByRole('button', { name: 'Одобрить' })[0]))
    await waitFor(() => expect(server.db.users.find((u) => u.id === 'q1')).toMatchObject({ role: 'admin', signup_pending: false }))
    await press(user, 'Отклонить')
    await answer(user, 'Отклонить заявку q2@romashka.test?', 'Отклонить')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Заявки на доступ' })).toBeNull())
  })
  it('ошибки действий видны', async () => {
    for (const key of ['POST /users/invites', 'POST /users', 'PATCH /users/:id', 'POST /users/:id/sessions/end', 'DELETE /users/invites/:id']) server.on(key, () => reply(409, `Отказ: ${key}`))
    const { user } = await openApp('#/settings/users')
    await press(user, 'Создать ссылку')
    expect(await screen.findByText('Отказ: POST /users/invites')).toBeVisible()
    await press(user, 'Отозвать')
    expect(await screen.findByText('Отказ: DELETE /users/invites/:id')).toBeVisible()
    await press(user, 'Отключить')
    expect(await screen.findByText('Отказ: PATCH /users/:id')).toBeVisible()
    await user.type(screen.getByLabelText('Email'), 'a@b.test')
    await press(user, 'Добавить')
    expect(await screen.findByText('Отказ: POST /users')).toBeVisible()
  })
})

describe('безопасность', () => {
  it('показывает и нестандартные значения, сохраняет черновик целиком', async () => {
    const { user } = await openApp('#/settings/security')
    const idle = await screen.findByLabelText('Выход при бездействии')
    expect(within(idle).getByRole('option', { selected: true })).toHaveTextContent('45 мин')
    await user.selectOptions(idle, '1 час')
    await user.selectOptions(screen.getByLabelText('Состав пароля'), 'Все 4 группы')
    await user.selectOptions(screen.getByLabelText('Срок действия пароля'), 'Без срока')
    await user.selectOptions(screen.getByLabelText('Кто может создать учётную запись'), 'Сами, сразу')
    const domains = screen.getByLabelText('Домены рабочей почты')
    await user.clear(domains)
    await user.type(domains, 'romashka.test; lutik.test  a.test')
    const length = screen.getByLabelText('Минимальная длина')
    await user.clear(length)
    await user.type(length, '5')
    await press(user, 'Сохранить')
    expect(await screen.findByText('Минимальная длина пароля — от 10 до 64 символов.')).toBeVisible()
    await user.clear(length)
    await user.type(length, '14')
    await save(user)
    expect(server.sent('PATCH /organization/security')).toEqual({ idle_minutes: 60, password_min_length: 14, password_classes: 4, password_max_age_days: 0,
      signup_mode: 'open', signup_domains: ['romashka.test', 'lutik.test', 'a.test'] })
  })
  it('ошибка загрузки видна', async () => {
    server.on('GET /organization/security', () => reply(500, 'Политика недоступна'))
    await openApp('#/settings/security')
    expect(await screen.findByText('Политика недоступна')).toBeVisible()
  })
})

describe('«Помощь»', () => {
  const search = () => screen.findByRole('searchbox', { name: 'Поиск по ответам' })
  it('ищет, открывает ответ и ведёт к настройке, а оттуда — назад', async () => {
    const { user } = await openApp('#/settings/help')
    await user.type(await search(), 'бюджет')
    expect(await heading(/^Найдено ответов: \d+/)).toBeVisible()
    expect(document.querySelectorAll('.help-snip mark').length).toBeGreaterThan(0)
    await user.keyboard('{Enter}')
    await at('#/settings/help/ai-budget')
    await user.click(must(document.querySelector<HTMLElement>('.help-a button.help-link')))
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/settings\/ai-limits\//))
    await waitFor(() => expect(document.querySelector('[data-flash]')).not.toBeNull())
    await press(user, /^К ответу/)
    await at('#/settings/help/ai-budget')
  })
  it('темы раскрываются, ответ закрывается повторным нажатием', async () => {
    const { user } = await openApp('#/settings/help')
    await user.click(must((await screen.findAllByRole('button', { name: /^Вакансии/ })).find((x) => x.className === 'help-topic')))
    await at('#/settings/help/jobs')
    const question = must(document.querySelector<HTMLElement>('.help-q'))
    await user.click(question)
    await at('#/settings/help/vac-new')
    await user.click(must(document.querySelector<HTMLElement>('.help-q[aria-expanded=true]')))
    await at('#/settings/help/jobs')
    await press(user, 'Все темы')
    await at('#/settings/help')
  })
  it('не нашлось — предлагает темы; Esc сначала очищает поиск', async () => {
    const { user } = await openApp('#/settings/help')
    await user.type(await search(), 'ъъъъъъъъ')
    expect(await screen.findByText('Такого ответа нет')).toBeVisible()
    await press(user, 'Показать все темы')
    await heading('Чаще всего спрашивают')
    await user.type(await search(), 'пароль')
    await user.keyboard('{Escape}')
    expect(await search()).toHaveValue('')
    await user.type(await search(), 'пароль')
    await user.click(screen.getByRole('button', { name: 'Очистить поиск' }))
    expect(await search()).toHaveValue('')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Настройки' })).toBeNull())
  })
  it('каждый ответ открывается, ссылки внутри рабочие', async () => {
    const { ANSWERS } = await import('../src/helpdesk')
    const { Help } = await import('../src/components/Help')
    const { render } = await import('@testing-library/react')
    const go = vi.fn()
    for (const id of Object.keys(ANSWERS)) {
      const view = render(<Help user={server.db.owner} focus={id} go={go} query="" onQuery={noop} onJump={noop} />)
      const text = must(view.container.querySelector('.help-a'))
      expect(text.textContent, id).not.toMatch(/\[\[|\]\]|\*\*|^@/)
      for (const b of text.querySelectorAll<HTMLElement>('button.help-link')) { go.mockClear(); fireEvent.click(b); expect(go, `${id}: ${b.textContent}`).toHaveBeenCalled() }
      for (const a of text.querySelectorAll('a')) expect(a.href).toMatch(/^https:\/\/github\.com\/xop1tt\/HR-Assistant\//)
      view.unmount()
    }
  })
  it('рекрутеру вместо ссылки на закрытый раздел — объяснение', async () => {
    server.db.owner.role = 'recruiter'
    await openApp('#/settings/help/ai-budget')
    await waitFor(() => expect(document.querySelector('.help-why')).not.toBeNull())
  })
  it('настройки сейчас нет — подсвечивается соседняя и объясняется почему', async () => {
    await openApp('#/settings/appearance/dim')
    await toast('Эта настройка появится, когда вы выберете фон')
    expect(document.querySelector('[data-set=background]')).toHaveAttribute('data-flash')
  })
})

describe('отчёты', () => {
  it('числа, воронка, причины и расход за выбранный период', async () => {
    const { user } = await openApp('#/reports')
    expect(await screen.findByText('резюме загружено')).toBeVisible()
    expect(screen.getAllByText('75%')[0]).toBeVisible()
    expect(screen.getByRole('row', { name: /Приглашено на интервью/ })).toHaveTextContent('5 · 13%')
    expect(screen.getByRole('row', { name: /недостаточно опыта/ })).toHaveTextContent('6')
    expect(screen.getByTitle('ИИ: не рекомендован, решение «Отказ»: 7')).toHaveClass('on')
    expect(screen.getByText(/30,5 ч/)).toBeVisible()
    await user.click(screen.getByRole('radio', { name: 'Год' }))
    await user.selectOptions(screen.getByLabelText('Вакансия'), 'Бухгалтер')
    await waitFor(() => expect(must(server.calls('GET /reports/analytics').at(-1)).query.toString()).toBe('days=365&vacancy_id=v2'))
    await press(user, 'Журнал и хранение резюме')
    await at('#/settings/data')
  })
  it('рекрутер видит свои решения; расхода без цен нет', async () => {
    server.db.owner.role = 'recruiter'
    must(server.db.analytics.spend).by_month = [{ month: '2026-06', cost: 0 }]
    server.db.analytics.agreement.rate = null
    await openApp('#/reports')
    await heading('Ваши решения')
    expect(screen.getByText(/Расхода в рублях пока нет/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Журнал и хранение резюме' })).toBeNull()
  })
  it('пустой период и ошибка', async () => {
    server.db.analytics.funnel.uploaded = 0
    const { user } = await openApp('#/reports')
    expect(await screen.findByText('За этот период резюме не загружали.')).toBeVisible()
    server.on('GET /reports/analytics', () => reply(500, 'Отчёт не собрался'))
    await user.click(screen.getByRole('radio', { name: '7 дней' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Отчёт не собрался')
  })
})

describe('подсказки «i»', () => {
  it('открываются нажатием, закрываются Esc, не закрывая окно', async () => {
    const { user } = await openApp('#/settings/data')
    const info = await button('Подробнее: Журнал действий')
    await user.click(info)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Журнал действий')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Настройки' })).toBeVisible()
    await user.click(info)
    await user.click(info)
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.click(info)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
  it('открываются наведением и гаснут, когда мышь ушла', async () => {
    const { user } = await openApp('#/settings/data')
    const info = await button('Подробнее: Журнал действий')
    await user.hover(info)
    const tip = await screen.findByRole('tooltip')
    await user.hover(tip)
    await user.unhover(tip)
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  })
})

describe('перенос на сервер', () => {
  it('показывает ход, итог и ошибку', async () => {
    server.db.owner.local_mode = true
    const { user } = await openApp('#/settings/transfer')
    const url = await screen.findByLabelText('Адрес сервера')
    await user.clear(url)
    await user.type(url, 'https://hr.romashka.test')
    await user.type(screen.getByLabelText('Email владельца на сервере'), 'anna@romashka.test')
    await user.type(screen.getByLabelText('Пароль'), PASSWORD)
    await press(user, 'Перенести')
    expect(await screen.findByText(/Переношу на https:\/\/hr\.romashka\.test: вакансий 0 из 2/)).toBeVisible()
    expect(screen.getByLabelText('Пароль')).toHaveValue('')
    Object.assign(server.db.transfer, { state: 'done', vacancies: 2, candidates: 5, skipped: 1 })
    expect(await screen.findByText(/перенесено вакансий 2, резюме 5 \(из них 1 уже были на сервере\)/)).toBeVisible()
    server.on('POST /transfer', () => reply(400, 'Неверный пароль'))
    await user.type(screen.getByLabelText('Пароль'), 'нет')
    await press(user, 'Перенести ещё раз')
    expect(await screen.findByText('Неверный пароль')).toBeVisible()
  })
  it('остановленный перенос называет причину', async () => {
    server.db.owner.local_mode = true
    Object.assign(server.db.transfer, { state: 'error', error: 'сервер недоступен' })
    await openApp('#/settings/transfer')
    expect(await screen.findByText('Перенос остановлен: сервер недоступен')).toBeVisible()
  })
})

describe('«О программе»', () => {
  it('сервер по http — предупреждение о паролях; localhost — нет', async () => {
    const { unmount } = await openApp('#/settings/about')
    await heading(/^AI-ассистент рекрутера/)
    expect(screen.queryByText(/открыт по http без шифрования/)).toBeNull()
    unmount()
    page.address = { hostname: '10.0.0.5' }
    await openApp('#/settings/about')
    expect(await screen.findByText(/открыт по http без шифрования/)).toBeVisible()
  })
  it('отчёты о сбоях выключаются', async () => {
    const { user } = await openApp('#/settings/about')
    await user.click(await screen.findByRole('switch', { name: 'Предлагать отправить отчёт после сбоя' }))
    await save(user)
    expect(server.sent('PUT /me/prefs')).toMatchObject({ ui: { crash_reports: false } })
  })
})
it('меню учётной записи открывает её раздел', async () => {
  const { user } = await openApp()
  await choose(user, /^Учётная запись: Анна/, 'Учётная запись')
  await at('#/settings/account')
})

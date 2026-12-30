import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { at, button, heading, openApp, press } from './support/app'
import { PASSWORD } from './support/data'
import { page } from './support/setup'
import { reply, server } from './support/server'

const field = (label: string | RegExp) => screen.findByLabelText(label)

describe('вход на сервер компании', () => {
  beforeEach(() => { server.db.user = null })

  it('пускает с верным паролем и показывает рабочее место', async () => {
    const { user } = await openApp()
    await heading('Вход')
    await user.type(await field('Email'), ' anna@romashka.test ')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Войти')
    await heading(/Анна/)
    expect(server.sent('POST /auth/login')).toEqual({ email: 'anna@romashka.test', password: PASSWORD, remember: false })
  })
  it('объясняет неверный пароль и остаётся на экране входа', async () => {
    const { user } = await openApp()
    await user.type(await field('Email'), 'anna@romashka.test')
    await user.type(await field('Пароль'), 'не тот')
    await press(user, 'Войти')
    expect(await screen.findByRole('alert')).toHaveTextContent('Неверный логин или пароль')
    expect(await button('Войти')).toBeEnabled()
  })
  it('говорит, что браузер не сохранил вход: по http советует HTTPS', async () => {
    server.on('GET /auth/me', () => reply(401, 'Войдите'))
    const { user } = await openApp()
    await user.type(await field('Email'), 'anna@romashka.test')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Войти')
    expect(await screen.findByRole('alert')).toHaveTextContent('HRA_COOKIE_SECURE')
    page.address = { protocol: 'https:' }
    await press(user, 'Войти')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Разрешите cookie'))
  })
  it('сервер не ответил — даёт повторить', async () => {
    server.on('GET /auth/config', () => reply(503, 'Сервер перезапускается'))
    const { user } = await openApp()
    expect(await screen.findByRole('alert')).toHaveTextContent('Сервер перезапускается')
    server.on('GET /auth/config', () => ({ signup_allowed: false, first_run: false }))
    await press(user, 'Повторить')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText(/Попросите администратора компании прислать приглашение/)).toBeVisible()
  })
  it('истёкший сеанс возвращает на вход с объяснением', async () => {
    server.db.user = server.db.owner
    const { user } = await openApp()
    await heading(/Анна/)
    server.on('GET /candidates', () => reply(401, 'Вы вышли из-за бездействия'))
    await press(user, /^Кандидаты/)
    expect(await screen.findByText('Вы вышли из-за бездействия')).toBeVisible()
    expect(await heading('Вход')).toBeVisible()
  })
})

describe('регистрация', () => {
  beforeEach(() => { server.db.user = null })

  it('первый запуск сервера: организация с кодом из установки', async () => {
    server.db.authConfig = { signup_allowed: true, first_run: true, setup_token_required: true }
    const { user } = await openApp()
    await heading('Первый запуск: создайте организацию')
    await user.type(await field(/Код первого запуска/), ' код-1 ')
    await user.type(await field('Название компании'), 'Лютик')
    await user.type(await field('Ваше имя'), 'Анна Смирнова')
    await user.type(await field('Email'), 'boss@lutik.test')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Создать и войти')
    await heading(/Анна/)
    expect(server.sent('POST /auth/register')).toEqual({ organization: 'Лютик', name: 'Анна Смирнова', email: 'boss@lutik.test', password: PASSWORD, setup_token: 'код-1' })
  })
  it('сотрудник подаёт заявку и ждёт одобрения', async () => {
    server.db.authConfig = { signup_allowed: true, first_run: false, join_allowed: true }
    const { user } = await openApp()
    await press(user, 'Зарегистрироваться сотрудником компании')
    await user.type(await field('Ваше имя'), 'Пётр')
    await user.type(await field('Рабочий email'), 'petr@romashka.test')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Зарегистрироваться')
    await heading('Заявка отправлена')
    expect(screen.getByText(/Администратор Ромашка получит её/)).toBeVisible()
    await press(user, 'Ко входу')
    await heading('Вход')
  })
  it('при свободной регистрации сотрудник сразу входит', async () => {
    server.db.authConfig = { signup_allowed: true, first_run: false, join_allowed: true }
    server.on('POST /auth/join', () => { server.db.user = server.db.owner; return { pending: false, organization_name: 'Ромашка', user: server.db.owner } })
    const { user } = await openApp()
    await press(user, 'Зарегистрировать новую организацию')
    await heading('Регистрация организации')
    await press(user, 'У меня уже есть аккаунт')
    await press(user, 'Зарегистрироваться сотрудником компании')
    await user.type(await field('Ваше имя'), 'Пётр')
    await user.type(await field('Рабочий email'), 'petr@romashka.test')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Зарегистрироваться')
    await heading(/Анна/)
  })
})

describe('приглашение по ссылке', () => {
  beforeEach(() => { server.db.user = null })

  it('принимается с именем и паролем, адрес приглашения не остаётся в строке', async () => {
    server.on('POST /auth/invite-info', () => ({ organization_name: 'Ромашка', role: 'admin', email: 'novy@romashka.test', expires_at: '', password_rules: 'не короче 12 символов' }))
    const { user } = await openApp('#/invite/tok-123')
    await heading('Приглашение: Ромашка')
    expect(screen.getByText(/Роль: владелец/)).toBeVisible()
    expect(screen.getByText('Не короче 12 символов.')).toBeVisible()
    expect(await field('Email')).toHaveAttribute('readonly')
    await user.type(await field('Ваше имя'), 'Новый')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Присоединиться')
    await at('#/')
    expect(server.sent('POST /auth/invite-accept')).toEqual({ token: 'tok-123', name: 'Новый', email: 'novy@romashka.test', password: PASSWORD })
  })
  it('показывает ошибку сервера', async () => {
    server.on('POST /auth/invite-accept', () => reply(409, 'Такой email уже есть'))
    const { user } = await openApp('#/invite/tok-123')
    await user.type(await field('Email'), 'a@b.test')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Присоединиться')
    expect(await screen.findByRole('alert')).toHaveTextContent('Такой email уже есть')
  })
  it('старая ссылка ведёт ко входу', async () => {
    server.on('POST /auth/invite-info', () => reply(404, 'Приглашение уже использовано'))
    const { user } = await openApp('#/invite/old')
    await heading('Приглашение недействительно')
    await press(user, 'Ко входу')
    expect(page.reloads).toBe(1)
    await at('#/')
  })
})

describe('смена пароля', () => {
  it('временный пароль нужно сменить, прежде чем работать', async () => {
    server.db.user = { ...server.db.owner, must_change_password: true, password_rules: 'не короче 12 символов' }
    server.on('POST /auth/password', () => { server.db.user = server.db.owner; return reply(204) })
    const { user } = await openApp()
    await heading('Задайте свой пароль')
    expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull()
    await user.type(await field('Временный пароль'), 'Hr-временный1')
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.type(await field('Повторите новый пароль'), 'другой')
    await press(user, 'Сохранить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароли не совпадают')
    expect(server.calls('POST /auth/password')).toHaveLength(0)
    await user.clear(await field('Повторите новый пароль'))
    await user.type(await field('Повторите новый пароль'), PASSWORD)
    await press(user, 'Сохранить')
    await heading(/Анна/)
    expect(server.sent('POST /auth/password')).toEqual({ current_password: 'Hr-временный1', new_password: PASSWORD })
  })
  it('истёкший пароль: причина названа, отказ сервера виден', async () => {
    server.db.user = { ...server.db.owner, must_change_password: true, password_expired: true }
    server.on('POST /auth/password', () => reply(400, 'Этот пароль уже был'))
    const { user } = await openApp()
    await heading('Срок действия пароля истёк')
    await user.type(await field('Текущий пароль'), 'старый')
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.type(await field('Повторите новый пароль'), PASSWORD)
    await press(user, 'Сохранить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Этот пароль уже был')
  })
})

describe('вход на своём компьютере', () => {
  beforeEach(() => { server.db.user = null; server.db.owner.local_mode = true; server.db.authConfig = { signup_allowed: false, first_run: false, local_mode: true } })

  it('запоминает, если попросили', async () => {
    const { user } = await openApp()
    await user.type(await field('Логин'), 'anna')
    await user.type(await field('Пароль'), PASSWORD)
    await user.click(await field('Запомнить меня на этом компьютере'))
    await press(user, 'Войти')
    await heading(/Анна/)
    expect(server.sent('POST /auth/login')).toEqual({ email: 'anna', password: PASSWORD, remember: true })
  })
  it('забытый пароль меняется по коду, и сразу выдаётся новый код', async () => {
    const { user } = await openApp()
    await press(user, 'Забыли пароль?')
    await heading('Восстановление пароля')
    await user.type(await field('Логин'), 'anna')
    await user.type(await field('Код восстановления'), 'AAAAA-BBBBB-CCCCC-DDDDD')
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.type(await field('Повторите новый пароль'), 'не то')
    await press(user, 'Сменить пароль и войти')
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароли не совпадают')
    await user.clear(await field('Повторите новый пароль'))
    await user.type(await field('Повторите новый пароль'), PASSWORD)
    await press(user, 'Сменить пароль и войти')
    await heading('Пароль изменён')
    expect(await field('Код восстановления')).toHaveTextContent('NEW11-NEW22-NEW33-NEW44')
    expect(await button('Продолжить работу')).toBeDisabled()
    await user.click(screen.getByLabelText(/Я сохранил/))
    await press(user, 'Продолжить работу')
    await heading(/Анна/)
  })
  it('неверный код объясняется без лишних подробностей', async () => {
    server.on('POST /auth/recover', () => reply(401, 'unauthorized'))
    const { user } = await openApp()
    await press(user, 'Забыли пароль?')
    await user.type(await field('Логин'), 'anna')
    await user.type(await field('Код восстановления'), 'нет')
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.type(await field('Повторите новый пароль'), PASSWORD)
    await press(user, 'Сменить пароль и войти')
    expect(await screen.findByRole('alert')).toHaveTextContent('Логин или код не подходят')
    await press(user, /Я вспомнил/)
    await heading('Вход')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('язык до входа', () => {
  it('переключается на экране входа', async () => {
    server.db.user = null
    const { user } = await openApp()
    await press(user, 'Русский')
    expect(page.reloads).toBe(0)
    await press(user, 'English')
    expect(page.reloads).toBe(1)
    expect(document.cookie).toContain('hra_lang=en')
  })
})

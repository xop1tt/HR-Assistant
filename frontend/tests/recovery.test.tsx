import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, at, button, heading, openApp, press } from './support/app'
import { CODE, NOW, PASSWORD } from './support/data'
import { startDesktop, stopDesktop } from './support/desktop'
import { must } from './support/must'
import { reply, server } from './support/server'
import { page } from './support/setup'

const field = (label: string | RegExp) => screen.findByLabelText(label)

describe('«Не могу войти»', () => {
  beforeEach(() => { server.db.user = null })

  it('без почты на сервере остаётся заявка владельцу', async () => {
    const { user } = await openApp()
    await user.type(await field('Email'), 'petr@romashka.test')
    await press(user, 'Не могу войти')
    await heading('Не могу войти')
    expect(screen.queryByRole('radio')).toBeNull()
    expect(await field('Рабочий email')).toHaveValue('petr@romashka.test')
    await user.click(await field('Телефон с кодами и резервные коды тоже потеряны'))
    await press(user, 'Отправить заявку')
    await heading('Заявка отправлена')
    expect(server.sent('POST /auth/forgot')).toEqual({ email: 'petr@romashka.test', way: 'owner', lost_second_step: true })
    // Не утверждаем, что такой человек есть.
    expect(screen.getByText(/Если petr@romashka.test есть в программе/)).toBeVisible()
    await press(user, 'Ко входу')
    await heading('Вход')
  })
  it('с почтой можно получить ссылку; отметка о телефоне в письмо не попадает', async () => {
    server.db.authConfig.mail_reset = true
    const { user } = await openApp()
    await press(user, 'Не могу войти')
    expect(screen.getByRole('radio', { name: 'Ссылка на почту' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Заявка владельцу' }))
    await user.click(await field('Телефон с кодами и резервные коды тоже потеряны'))
    await user.click(screen.getByRole('radio', { name: 'Ссылка на почту' }))
    await user.type(await field('Рабочий email'), 'petr@romashka.test')
    await press(user, 'Прислать ссылку')
    await heading('Проверьте почту')
    expect(server.sent('POST /auth/forgot')).toEqual({ email: 'petr@romashka.test', way: 'email', lost_second_step: false })
  })
  it('отказ сервера виден, можно вернуться', async () => {
    server.on('POST /auth/forgot', () => reply(429, 'Слишком много запросов'))
    const { user } = await openApp()
    await press(user, 'Не могу войти')
    await user.type(await field('Рабочий email'), 'petr@romashka.test')
    await press(user, 'Отправить заявку')
    expect(await screen.findByRole('alert')).toHaveTextContent('Слишком много запросов')
    await press(user, 'Ко входу')
    await heading('Вход')
  })
})

describe('новый пароль по ссылке', () => {
  beforeEach(() => { server.db.user = null })
  const fill = async (user: Awaited<ReturnType<typeof openApp>>['user'], repeat: string = PASSWORD) => {
    await user.clear(await field(/^Новый пароль/))
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.clear(await field('Повторите новый пароль'))
    await user.type(await field('Повторите новый пароль'), repeat)
    await press(user, 'Сохранить и войти')
  }

  it('показывает логин, задаёт пароль и впускает; ссылка не остаётся в адресе', async () => {
    const { user } = await openApp('#/reset/tok-456')
    await heading('Новый пароль')
    expect(await screen.findByText('Ваш логин: anna@romashka.test · Ромашка')).toBeVisible()
    expect(screen.getByText('Не короче 12 символов.')).toBeVisible()
    await fill(user, 'другой')
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароли не совпадают')
    expect(server.calls('POST /auth/reset')).toHaveLength(0)
    await fill(user)
    await at('#/')
    await heading(/Анна/)
    expect(server.sent('POST /auth/reset')).toEqual({ token: 'tok-456', new_password: PASSWORD })
  })
  it('двухфакторный вход остаётся: нужен и код', async () => {
    server.db.owner.two_factor = true
    const { user } = await openApp('#/reset/tok-456')
    expect(await screen.findByText(/двухфакторный вход остаётся включённым/)).toBeVisible()
    await fill(user)
    await heading('Подтвердите вход')
    await press(user, 'Назад')
    await fill(user)
    await user.type(await field('Код из приложения'), `${CODE}{Enter}`)
    await heading(/Анна/)
    expect(server.sent('POST /auth/reset')).toEqual({ token: 'tok-456', new_password: PASSWORD, code: CODE })
  })
  it('ссылка открывается и тогда, когда кто-то уже вошёл', async () => {
    server.db.user = server.db.owner
    const { user } = await openApp('#/reset/tok-456')
    await heading('Новый пароль')
    await fill(user)
    await heading(/Анна/)
    expect(server.sent('POST /auth/reset')).toEqual({ token: 'tok-456', new_password: PASSWORD })
  })
  it('старая ссылка ведёт ко входу, отказ в пароле виден', async () => {
    server.on('POST /auth/reset', () => reply(422, 'Пароль слишком простой'))
    const first = await openApp('#/reset/tok-456')
    await fill(first.user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароль слишком простой')
    first.unmount()
    server.on('POST /auth/reset-info', () => reply(404, 'Ссылка уже использована'))
    const { user } = await openApp('#/reset/old')
    await heading('Ссылка не работает')
    expect(screen.getByText('Ссылка уже использована')).toBeVisible()
    await press(user, 'Ко входу')
    expect(page.reloads).toBe(1)
  })
})

describe('владелец возвращает доступ', () => {
  const ask = (patch = {}) => Object.assign(must(server.db.users[1]), { access_requested_at: NOW, ...patch })

  it('заявка видна в уведомлениях и в «Пользователях»; ссылка копируется', async () => {
    ask({ two_factor: true, access_lost_second_step: true })
    server.db.today.access_requests = 1
    const copied = vi.fn(() => Promise.resolve())
    const { user } = await openApp()
    await press(user, /^Уведомления/)
    await user.click(await screen.findByRole('menuitem', { name: /Не могут войти: 1/ }))
    await at('#/settings/users')
    const requests = within(await screen.findByRole('region', { name: 'Просят вернуть доступ' }))
    expect(requests.getByText('Пишет, что потеряны и телефон, и резервные коды.')).toBeVisible()
    await user.click(requests.getByRole('button', { name: 'Выдать ссылку' }))
    const box = within(await screen.findByRole('region', { name: /^Ссылка для/ }))
    // Защиту по умолчанию не снимаем, даже если об этом просят в заявке.
    expect(box.getByRole('checkbox')).not.toBeChecked()
    await user.click(box.getByRole('checkbox'))
    await user.click(box.getByRole('button', { name: 'Создать ссылку для пароля' }))
    expect(server.sent('POST /users/petr/reset-link')).toEqual({ reset_second_step: true })
    expect((await box.findByLabelText<HTMLInputElement>('Ссылка для нового пароля')).value).toMatch(/#\/reset\/tok-456$/)
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(copied)
    await user.click(box.getByRole('button', { name: 'Копировать' }))
    expect(copied).toHaveBeenCalledWith(expect.stringMatching(/#\/reset\/tok-456$/))
    await user.click(box.getByRole('button', { name: 'Готово' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Просят вернуть доступ' })).toBeNull())
  })
  it('ссылку можно выдать и без заявки; отказ сервера виден', async () => {
    const { user } = await openApp('#/settings/users')
    await press(user, 'Забыл пароль')
    const box = within(await screen.findByRole('region', { name: /^Ссылка для/ }))
    expect(box.queryByRole('checkbox')).toBeNull()
    server.on('POST /users/:id/reset-link', () => reply(409, 'Сначала включите'))
    await user.click(box.getByRole('button', { name: 'Создать ссылку для пароля' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Сначала включите')
    await user.click(box.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('region', { name: /^Ссылка для/ })).toBeNull()
  })
  it('заявку можно отклонить', async () => {
    ask()
    const { user } = await openApp('#/settings/users')
    await press(user, 'Отклонить')
    await answer(user, /Отклонить просьбу/, 'Отмена')
    expect(server.calls('DELETE /users/petr/access-request')).toHaveLength(0)
    server.on('DELETE /users/:id/access-request', () => reply(404, 'Заявка не найдена'))
    await press(user, 'Отклонить')
    await answer(user, /Отклонить просьбу/, 'Отклонить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Заявка не найдена')
    await button('Выдать ссылку')
  })
})

describe('Windows Hello: забыто всё, программа на своём компьютере', () => {
  beforeEach(() => { server.db.user = null; server.db.authConfig.local_mode = true })
  afterEach(stopDesktop)
  const HELLO = 'Подтвердить через Windows Hello'
  const answers = (token: string, error = '') => act(() => must(window.__hraDesktopHello)({ token, error }))
  const open = async (hello = true) => {
    const program = startDesktop({ hello })
    const { openApp: start } = await import('./support/app')
    const { user } = await start()
    await press(user, 'Забыли пароль?')
    return { user, program }
  }
  const fill = async (user: Awaited<ReturnType<typeof openApp>>['user'], repeat: string = PASSWORD) => {
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.clear(await field('Повторите новый пароль'))
    await user.type(await field('Повторите новый пароль'), repeat)
    await press(user, 'Сохранить и войти')
  }

  it('показывает логин, меняет пароль и выдаёт новый код восстановления', async () => {
    const { user, program } = await open()
    await press(user, HELLO)
    expect(program.names()).toContain('hello')
    expect(await button('Ответьте в окне Windows…')).toBeDisabled()
    await answers('tok-hello')
    await heading('Новый пароль')
    expect(await screen.findByText('anna@romashka.test')).toBeVisible()
    await fill(user, 'не то')
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароли не совпадают')
    await user.clear(await field(/^Новый пароль/))
    await fill(user)
    await heading('Пароль изменён')
    expect(server.sent('POST /auth/local/reset')).toEqual({ token: 'tok-hello', new_password: PASSWORD, drop_second_step: false })
    expect(await field('Код восстановления')).toHaveTextContent('NEW11-NEW22-NEW33-NEW44')
  })
  it('двухфакторный вход остаётся, пока не сказано, что телефон и коды потеряны', async () => {
    server.db.owner.two_factor = true
    const { user } = await open()
    await press(user, HELLO)
    await answers('tok-hello')
    await fill(user)
    await heading('Подтвердите вход')
    await press(user, 'Назад')
    await user.click(await field('Телефон с кодами и резервные коды тоже потеряны'))
    expect(screen.getByText(/Двухфакторный вход выключится/)).toBeVisible()
    await press(user, 'Сохранить и войти')
    await heading('Пароль изменён')
    expect(server.sent('POST /auth/local/reset')).toMatchObject({ drop_second_step: true })
  })
  it('отказ и ошибка Windows не мешают попробовать снова', async () => {
    const { user, program } = await open()
    await press(user, HELLO)
    await answers('')
    expect(await button(HELLO)).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
    await press(user, HELLO)
    await answers('', 'На этом компьютере не настроен Windows Hello.')
    expect(await screen.findByRole('alert')).toHaveTextContent('не настроен Windows Hello')
    program.errors.hello = 'Неизвестная команда программы'
    await press(user, HELLO)
    expect(await screen.findByRole('alert')).toHaveTextContent('Неизвестная команда')
    expect(await button(HELLO)).toBeEnabled()
  })
  it('просроченное разрешение объясняется, со страницы можно вернуться', async () => {
    server.on('POST /auth/reset-info', () => reply(404, 'Ссылка не найдена'))
    const { user } = await open()
    await press(user, HELLO)
    await answers('tok-old')
    expect(await screen.findByRole('alert')).toHaveTextContent('Ссылка не найдена')
    await press(user, 'Ко входу')
    await heading('Вход')
  })
  it('без Windows Hello кнопки нет', async () => {
    await open(false)
    await heading('Восстановление пароля')
    expect(screen.queryByRole('button', { name: HELLO })).toBeNull()
  })
})

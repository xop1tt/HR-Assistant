import { screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, button, heading, openApp, press } from './support/app'
import { CODE, NOW, PASSWORD } from './support/data'
import { must } from './support/must'
import { reply, server } from './support/server'

const field = (label: string | RegExp) => screen.findByLabelText(label)
type Person = Awaited<ReturnType<typeof openApp>>['user']

const turnedOn = (left = 10) => {
  server.db.owner.two_factor = true
  server.db.twoFactor = { enabled: true, enabled_at: NOW, backup_codes_left: left, available: true }
}

describe('вход в два шага', () => {
  beforeEach(() => { server.db.user = null; turnedOn() })
  const password = async (user: Person) => {
    await user.type(await field('Email'), 'anna@romashka.test')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Войти')
    await heading('Подтвердите вход')
  }

  it('после пароля спрашивает код и только потом впускает', async () => {
    const { user } = await openApp()
    await password(user)
    expect(screen.queryByRole('alert')).toBeNull()
    const code = await field('Код из приложения')
    expect(code).toHaveFocus()
    expect(code).toHaveAttribute('autocomplete', 'one-time-code')
    await user.type(code, '000000')
    await press(user, 'Подтвердить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Код не подошёл')
    await user.clear(code)
    await user.type(code, `${CODE}{Enter}`)
    await heading(/Анна/)
    expect(server.sent('POST /auth/login')).toEqual({ email: 'anna@romashka.test', password: PASSWORD, remember: false, code: CODE })
  })
  it('без телефона принимает резервный код', async () => {
    const { user } = await openApp()
    await password(user)
    await press(user, 'Нет телефона? Резервный код')
    await user.type(await field('Резервный код'), 'AAAAA-22222{Enter}')
    await heading(/Анна/)
    expect(server.sent('POST /auth/login')).toMatchObject({ code: 'AAAAA-22222' })
  })
  it('назад — снова логин и пароль, пароль стёрт', async () => {
    const { user } = await openApp()
    await password(user)
    await press(user, 'Нет телефона? Резервный код')
    await press(user, 'Ввести код из приложения')
    await press(user, 'Назад')
    await heading('Вход')
    expect(await field('Пароль')).toHaveValue('')
  })
  it('программа на компьютере: код нужен и при входе, и при восстановлении пароля', async () => {
    server.db.owner.local_mode = true
    server.db.authConfig = { signup_allowed: false, first_run: false, local_mode: true }
    const { user } = await openApp()
    await user.type(await field('Логин'), 'anna')
    await user.type(await field('Пароль'), PASSWORD)
    await press(user, 'Войти')
    await heading('Подтвердите вход')
    await press(user, 'Назад')
    await press(user, 'Забыли пароль?')
    await user.type(await field('Код восстановления'), 'AAAAA-BBBBB-CCCCC-DDDDD')
    await user.type(await field(/^Новый пароль/), PASSWORD)
    await user.type(await field('Повторите новый пароль'), PASSWORD)
    await press(user, 'Сменить пароль и войти')
    await heading('Подтвердите вход')
    await user.type(await field('Код из приложения'), '000000{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Код не подошёл')
    await user.clear(await field('Код из приложения'))
    await user.type(await field('Код из приложения'), `${CODE}{Enter}`)
    await heading('Пароль изменён')
    expect(server.sent('POST /auth/recover')).toMatchObject({ login: 'anna', code: CODE })
  })
})

describe('двухфакторный вход в настройках', () => {
  const row = async () => within(must((await screen.findByText('Двухфакторный вход')).closest<HTMLElement>('.srow')))
  const confirm = async (user: Person, action: string, code = '') => {
    await user.type((await row()).getByLabelText('Текущий пароль'), PASSWORD)
    if (code) await user.type((await row()).getByLabelText('Код из приложения или резервный'), code)
    await user.click((await row()).getByRole('button', { name: action }))
  }

  it('включается по QR-коду, резервные коды нужно сохранить', async () => {
    const copied = vi.fn(() => Promise.resolve())
    const { user } = await openApp('#/settings/account')
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(copied)
    expect(await screen.findByText(/Выключен. После пароля/)).toBeVisible()
    await press(user, 'Включить')
    await confirm(user, 'Продолжить')
    expect(await screen.findByAltText('QR-код для приложения с кодами')).toHaveAttribute('src', expect.stringMatching(/^data:image/))
    expect(screen.getByText('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567')).toBeInTheDocument()
    await user.type(await field('Код из приложения'), '111111')
    await press(user, 'Включить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Код не подошёл')
    await user.clear(await field('Код из приложения'))
    await user.type(await field('Код из приложения'), `${CODE}{Enter}`)
    const list = await screen.findByRole('list', { name: 'Резервные коды' })
    expect(within(list).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['AAAAA-22222', 'BBBBB-33333'])
    await user.click((await row()).getByRole('button', { name: 'Копировать' }))
    expect(copied).toHaveBeenCalledWith('AAAAA-22222\r\nBBBBB-33333')
    expect(await button('Готово')).toBeDisabled()
    await user.click(screen.getByLabelText(/Я сохранил/))
    await press(user, 'Готово')
    expect(await screen.findByText(/^Включён .+ Резервных кодов осталось: 10\.$/)).toBeVisible()
    expect(screen.queryByText('AAAAA-22222')).toBeNull()
  })
  it('новые резервные коды, смена телефона и отмена', async () => {
    turnedOn(2)
    const { user } = await openApp('#/settings/account')
    expect(await screen.findByText(/Резервные коды заканчиваются/)).toBeVisible()
    await press(user, 'Новые резервные коды')
    await confirm(user, 'Выпустить новые коды', CODE)
    expect(await screen.findByText('NEWNE-WNEWN')).toBeVisible()
    expect(server.sent('POST /auth/2fa/backup-codes')).toEqual({ password: PASSWORD, code: CODE })
    await user.click(screen.getByLabelText(/Я сохранил/))
    await press(user, 'Готово')
    await press(user, 'Сменить телефон')
    await user.click((await row()).getByRole('button', { name: 'Отмена' }))
    await press(user, 'Сменить телефон')
    await confirm(user, 'Продолжить', CODE)
    await screen.findByAltText('QR-код для приложения с кодами')
    await user.click((await row()).getByRole('button', { name: 'Отмена' }))
    await button('Сменить телефон')
  })
  it('выключается паролем и кодом; отказ сервера виден', async () => {
    turnedOn()
    const { user } = await openApp('#/settings/account')
    await press(user, 'Выключить')
    server.on('POST /auth/2fa/disable', () => reply(400, 'Код не подошёл'))
    await confirm(user, 'Выключить', '000000')
    expect(await screen.findByRole('alert')).toHaveTextContent('Код не подошёл')
    server.on('POST /auth/2fa/disable', () => ({ enabled: false, enabled_at: null, backup_codes_left: 0, available: true }))
    await user.click((await row()).getByRole('button', { name: 'Выключить' }))
    expect(await screen.findByText(/Выключен. После пароля/)).toBeVisible()
  })
  it('на сервере без ключа шифрования объясняет, почему не включить', async () => {
    server.db.twoFactor.available = false
    await openApp('#/settings/account')
    expect(await screen.findByText(/не задан HRA_SECRET_KEY/)).toBeVisible()
    expect(await button('Включить')).toBeDisabled()
  })
  it('ошибка загрузки не прячет остальную страницу', async () => {
    server.on('GET /auth/2fa', () => reply(500, 'Сбой'))
    await openApp('#/settings/account')
    expect(await screen.findByRole('alert')).toHaveTextContent('Сбой')
    await button('Сменить пароль')
  })
})

describe('сброс сотруднику', () => {
  it('владелец сбрасывает второй шаг после подтверждения, себе — не может', async () => {
    server.db.owner.two_factor = true
    must(server.db.users[1]).two_factor = true
    const { user } = await openApp('#/settings/users')
    await waitFor(() => expect(screen.getAllByText(/двухфакторный вход/)).toHaveLength(2))
    const reset = screen.getAllByRole('button', { name: 'Сбросить' })
    expect(reset).toHaveLength(1)
    await user.click(must(reset[0]))
    await answer(user, /Выключить двухфакторный вход у Сотрудник petr/, 'Отмена')
    expect(server.calls('POST /users/petr/2fa/reset')).toHaveLength(0)
    await user.click(must(reset[0]))
    await answer(user, /Выключить двухфакторный вход у Сотрудник petr/, 'Выключить')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Сбросить' })).toBeNull())
  })
  it('отказ сервера виден', async () => {
    must(server.db.users[1]).two_factor = true
    server.on('POST /users/:id/2fa/reset', () => reply(409, 'Уже выключен'))
    const { user } = await openApp('#/settings/users')
    await press(user, 'Сбросить')
    await answer(user, /Выключить двухфакторный вход/, 'Выключить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Уже выключен')
  })
})

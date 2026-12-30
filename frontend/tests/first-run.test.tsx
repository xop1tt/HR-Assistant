import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { button, heading, openApp, press } from './support/app'
import { PASSWORD } from './support/data'
import { reply, server } from './support/server'
import { must } from './support/must'
import { noop } from '../src/noop'

const field = (label: string | RegExp) => screen.findByLabelText(label)
const image = () => new File(['png'], 'я.png', { type: 'image/png' })

describe('мастер первого запуска', () => {
  beforeEach(() => {
    Object.assign(server.db.owner, { local_mode: true, setup_required: true, name: 'Владелец', password_rules: 'не короче 10 символов' })
    server.db.aiStatus = { source: 'server', roles: {} }
  })
  const account = async () => {
    const app = await openApp()
    await press(app.user, 'Начать')
    await app.user.type(await field(/^Ваше имя/), 'Анна Смирнова')
    await app.user.type(await field(/^Логин/), 'anna')
    await app.user.type(await field(/^Пароль/), PASSWORD)
    await app.user.type(await field('Повторите пароль'), PASSWORD)
    return app
  }

  it('проводит от приветствия до подключённого ИИ', async () => {
    const { user } = await account()
    await press(user, 'Создать учётную запись')
    // Дальше — только после отметки, что код сохранён: другого способа вернуть пароль нет.
    expect(await field('Код восстановления')).toHaveTextContent('AAAAA-BBBBB-CCCCC-DDDDD')
    expect(await button('Дальше')).toBeDisabled()
    await user.click(await field(/Я сохранил/))
    await press(user, 'Дальше')

    await heading('Фото')
    await user.upload(must(document.querySelector<HTMLInputElement>('input[type=file]')), image())
    await button('Заменить фото')
    await press(user, 'Убрать')
    await press(user, 'Пропустить')

    await press(user, /^GigaChat/)
    fireEvent.change(await field(/^API-ключ/), { target: { value: 'k'.repeat(24) } })
    await press(user, 'Подключить')
    expect(await screen.findByText('GigaChat подключён.')).toBeVisible()
    await press(user, 'Готово')
    await press(user, 'Начать работу')
    await heading(/Анна/)
    expect(server.sent('POST /auth/local/setup')).toEqual({ login: 'anna', name: 'Анна Смирнова', password: PASSWORD })
  })
  it('разные пароли и отказ сервера не дают пройти дальше', async () => {
    const { user } = await account()
    await user.type(await field('Повторите пароль'), 'x')
    await press(user, 'Создать учётную запись')
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароли не совпадают')
    server.on('POST /auth/local/setup', () => reply(400, 'Логин занят'))
    await user.type(await field('Повторите пароль'), '{Backspace}')
    await press(user, 'Создать учётную запись')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Логин занят'))
    await press(user, 'Назад')
    await heading('Добро пожаловать')
  })
  it('ИИ можно подключить позже; уже подключённый — виден', async () => {
    server.db.aiStatus.roles = { strong: { provider: 'mock', model: 'm' } }
    const { user } = await account()
    await press(user, 'Создать учётную запись')
    await user.click(await field(/Я сохранил/))
    await press(user, 'Дальше')
    server.on('PUT /me/avatar', () => reply(413, 'Файл больше 5 МБ'))
    await user.upload(must(document.querySelector<HTMLInputElement>('input[type=file]')), image())
    expect(await screen.findByRole('alert')).toHaveTextContent('Файл больше 5 МБ')
    await press(user, 'Пропустить')
    expect(await screen.findByText(/ИИ уже подключён/)).toBeVisible()
    await press(user, 'Начать работу')
    await heading(/Анна/)
  })
  it('без ответа о моделях мастер всё равно можно закончить', async () => {
    server.on('GET /ai/status', () => reply(500, 'Сбой'))
    server.on('GET /ai/catalog', () => reply(500, 'Сбой'))
    const { user } = await account()
    await press(user, 'Создать учётную запись')
    await user.click(await field(/Я сохранил/))
    await press(user, 'Дальше')
    await press(user, 'Пропустить')
    await press(user, 'Пропустить, подключу позже')
    expect(await heading(/Анна/)).toBeVisible()
  })
})

describe('код восстановления', () => {
  it('копируется и сохраняется в файл с логином', async () => {
    Object.assign(server.db.owner, { local_mode: true, email: 'anna' })
    const { user } = await openApp('#/settings/account')
    await user.type(await field('Текущий пароль'), PASSWORD)
    await press(user, 'Выпустить новый код')
    expect(await field('Код восстановления')).toHaveTextContent('EEEEE-FFFFF-GGGGG-HHHHH')
    await press(user, 'Копировать')
    await button('Скопировано')
    expect(await navigator.clipboard.readText()).toBe('EEEEE-FFFFF-GGGGG-HHHHH')

    let saved: Blob | undefined
    URL.createObjectURL = (b) => { saved = b as Blob; return 'blob:x' }
    URL.revokeObjectURL = noop
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(noop)
    await press(user, 'Сохранить в файл')
    expect(click).toHaveBeenCalledOnce()
    expect(await must(saved).text()).toMatch(/Логин: anna\r\nКод: EEEEE-FFFFF-GGGGG-HHHHH/)
    await user.click(await field(/Я сохранил/))
    await press(user, 'Готово')
    await button('Выпустить новый код')
  })
})

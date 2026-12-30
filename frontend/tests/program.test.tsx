import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, button, heading, openApp, press } from './support/app'
import { startDesktop, stopDesktop } from './support/desktop'
import { server } from './support/server'
import { noop } from '../src/noop'

type User = Awaited<ReturnType<typeof openApp>>['user']
const bar = () => screen.queryByRole('region', { name: 'Несохранённые изменения' })
const save = async (user: User) => { await press(user, 'Сохранить'); await waitFor(() => expect(bar()).toBeNull()) }
const settings = { server_url: '', channel: 'stable' as const, auto_download: true, auto_install: true, check_on_start: true }
const update = { version: '0.7.0', notes: '## Новое\n**Быстрее** поиск', date: null }
const status = () => document.querySelector('[data-set=updates] [role=status]')?.textContent

beforeEach(() => { server.db.owner.local_mode = true })
afterEach(stopDesktop)

describe('окно программы', () => {
  it('кнопки заголовка сворачивают, разворачивают и закрывают окно', async () => {
    const program = startDesktop()
    const { user } = await openApp()
    await heading(/Анна/) // до этого показан заголовок экрана загрузки
    await press(user, 'Свернуть окно')
    await press(user, 'Развернуть окно')
    act(() => program.push({ maximized: true }))
    await press(user, 'Восстановить размер окна')
    await press(user, 'Закрыть окно')
    expect(program.commands.filter((c) => c.cmd === 'win').map((c) => c.params.op)).toEqual(['minimize', 'maximize', 'maximize', 'close'])
  })
  it('на экране входа заголовок тоже есть: окно можно закрыть', async () => {
    startDesktop()
    server.db.user = null
    await openApp()
    await heading('Вход')
    expect(await button('Закрыть окно')).toBeVisible()
  })
})

describe('режим работы', () => {
  it('переход на сервер компании: адрес обязателен', async () => {
    const program = startDesktop()
    const { user } = await openApp('#/settings/app')
    await user.click(await screen.findByRole('radio', { name: /^Сервер компании/ }))
    await press(user, 'Сохранить')
    expect(await screen.findByText(/Впишите адрес сервера, например/)).toBeVisible()
    expect(program.names()).not.toContain('save')
    program.errors.save = 'Сервер не отвечает'
    await user.type(screen.getByLabelText('Адрес сервера'), ' https://hr.romashka.test ')
    await press(user, 'Сохранить')
    expect(await screen.findByText('Сервер не отвечает')).toBeVisible()
    expect(program.last('save')).toEqual({ server_url: 'https://hr.romashka.test' })
    program.errors = {}
    await user.type(screen.getByLabelText('Адрес сервера'), '{Enter}')
    await waitFor(() => expect(bar()).toBeNull())
  })
  it('возврат на этот компьютер стирает адрес сервера', async () => {
    const program = startDesktop({ mode: 'server', settings: { ...settings, server_url: 'https://hr.test' }, server_error: 'Нет связи с сервером' })
    const { user } = await openApp('#/settings/app')
    expect(await screen.findByRole('alert')).toHaveTextContent('Нет связи с сервером')
    await press(user, 'Повторить')
    await waitFor(() => expect(program.names()).toContain('retry'))
    const local = screen.getByRole('radio', { name: 'На этом компьютере' })
    expect(local).toHaveAccessibleDescription('Для одного рекрутера, данные хранятся здесь.')
    await user.click(local)
    await save(user)
    expect(program.last('save')).toEqual({ server_url: '' })
  })
  it('во время подключения и под управлением администратора менять нельзя', async () => {
    const locked = { server_url: true, channel: true, updates: false, auto_download: true, auto_install: true, proxy: false }
    startDesktop({ mode: 'server', connecting: true, managed: true, locked, local_available: false })
    await openApp('#/settings/app')
    expect(await screen.findByText('Настройки администратора')).toBeVisible()
    expect(screen.getByText(/Подключаюсь…/u)).toBeVisible()
    expect(screen.getByText(/В этой сборке нет локального движка/)).toBeVisible()
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled()
    expect(screen.getByLabelText('Адрес сервера')).toBeDisabled()
  })
  it('журналы — в «Поддержке», про обновления в «Программе» ни слова', async () => {
    const program = startDesktop()
    const { user } = await openApp('#/settings/app')
    await screen.findByText('Где хранятся данные')
    expect(screen.queryByRole('button', { name: 'Папка журналов' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Обновления' })).toBeNull()
    await press(user, 'Поддержка')
    await press(user, 'Папка журналов')
    await waitFor(() => expect(program.names()).toContain('logs'))
  })
})

describe('обновления', () => {
  it('версия написана на странице один раз, лицензии нет', async () => {
    startDesktop({ app_version: '9.8.7' })
    await openApp('#/settings/about') // прежний адрес
    expect(await screen.findByText('Установленная версия')).toBeVisible()
    expect(screen.getAllByText(/^(?!v).*9\.8\.7/)).toHaveLength(1)
    expect(screen.queryByText(/Лицензия/)).toBeNull()
  })
  it('состояние описано словами, пока программа проверяет, качает и ставит', async () => {
    const program = startDesktop({ last_check: null })
    await openApp('#/settings/updates')
    await waitFor(() => expect(status()).toBe('Ещё не проверялось.'))
    act(() => program.push({ last_check: 1_781_000_000 }))
    expect(status()).toBe('Установлена последняя версия канала.')
    act(() => program.push({ phase: 'checking' }))
    expect(status()).toBe('Проверяю канал…')
    act(() => program.push({ phase: 'downloading', available: update, total: 200, downloaded: 50 }))
    expect(status()).toBe('Скачиваю 0.7.0…')
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '50')
    act(() => program.push({ phase: 'installing' }))
    expect(status()).toBe('Запускаю установку…')
    act(() => program.push({ phase: 'idle', available: { ...update, version: '0.7.0-beta.1' }, error: 'Не хватает места на диске' }))
    expect(status()).toBe('Доступна версия 0.7.0-beta.1 (Beta).')
    expect(screen.getByText('Не хватает места на диске')).toBeVisible()
  })
  it('состояние, пришедшее сразу после отрисовки, не теряется', async () => {
    const program = startDesktop({ last_check: null })
    const [{ useDesktop }, { useLayoutEffect }, { render }] = await Promise.all([import('../src/desktop'), import('react'), import('@testing-library/react')])
    act(() => program.push({}))
    // Программа отвечает до эффектов React, когда экран уже нарисован по прежнему состоянию.
    function Early() {
      const state = useDesktop()
      useLayoutEffect(() => { if (!program.state.last_check) program.push({ last_check: 1_781_000_000 }) }, [])
      return <output>{state?.last_check ? 'проверено' : 'не проверялось'}</output>
    }
    render(<Early />)
    expect(screen.getByRole('status')).toHaveTextContent(/^проверено$/)
  })
  it('проверить, скачать, установить', async () => {
    const program = startDesktop({ available: update })
    const { user } = await openApp('#/settings/updates')
    await press(user, 'Проверить сейчас')
    await waitFor(() => expect(program.last('check')).toEqual({}))
    expect(screen.getByText(/Быстрее поиск/)).toHaveTextContent('Новое Быстрее поиск')
    program.errors.check = 'Нет интернета'
    await waitFor(async () => expect(await button('Скачать 0.7.0')).toBeEnabled())
    await press(user, 'Скачать 0.7.0')
    expect(await screen.findByText('Нет интернета')).toBeVisible()
    expect(program.last('check')).toEqual({ download: '1' })
    act(() => program.push({ phase: 'ready', ready_version: '0.7.0' }))
    expect(status()).toMatch(/Она установится, когда вы закроете программу/)
    await press(user, 'Установить и перезапустить')
    await waitFor(() => expect(program.names()).toContain('install'))
  })
  it('кнопка в левом меню появляется, когда обновление скачано, и перезапускает программу', async () => {
    const program = startDesktop({ available: update })
    const { user } = await openApp()
    await heading(/Анна/)
    const restart = () => screen.queryByRole('button', { name: 'Перезапустить для обновления' })
    act(() => program.push({ phase: 'downloading', total: 200, downloaded: 50 }))
    expect(restart()).toBeNull()
    act(() => program.push({ phase: 'ready', ready_version: '0.7.0' }))
    expect(restart()).toHaveAttribute('title', 'Перезапустить для обновления: версия 0.7.0 скачана')
    act(() => program.push({ phase: 'checking' })) // плановая проверка канала: кнопка на месте, но ставить пока нельзя
    expect(restart()).toBeDisabled()
    act(() => program.push({ phase: 'ready' }))
    program.errors.install = 'Нет скачанного обновления'
    await press(user, 'Перезапустить для обновления')
    expect(await screen.findByText('Нет скачанного обновления')).toBeVisible()
    expect(program.last('install')).toEqual({})
    act(() => program.push({ phase: 'installing', ready_version: null }))
    expect(await button('Перезапускаю…')).toBeDisabled()
  })
  it('если программу обновляет администратор, кнопки перезапуска в меню нет', async () => {
    startDesktop({ phase: 'ready', ready_version: '0.7.0', update_mode: 'notify' })
    await openApp()
    await heading(/Анна/)
    expect(screen.queryByRole('button', { name: 'Перезапустить для обновления' })).toBeNull()
  })
  it('на Beta — только после подтверждения; сохраняется кнопкой', async () => {
    const program = startDesktop({ available: update })
    const { user } = await openApp('#/settings/updates')
    const beta = await screen.findByRole('radio', { name: /^Beta/ })
    await user.click(beta)
    await answer(user, 'Перейти на канал Beta?', 'Отмена')
    expect(beta).not.toBeChecked()
    await user.click(beta)
    await answer(user, 'Перейти на канал Beta?', 'Перейти на Beta')
    await user.click(screen.getByRole('switch', { name: 'Проверять обновления при запуске' }))
    expect(await button('Проверить сейчас')).toBeDisabled() // сначала сохранить изменения
    program.errors.save = 'Настройки не записались'
    await press(user, 'Сохранить')
    expect(await screen.findByText('Настройки не записались')).toBeVisible()
    program.errors = {}
    await save(user)
    expect(program.last('save')).toEqual({ channel: 'beta', check_on_start: '0' })
  })
  it('без скачивания автоустановка недоступна', async () => {
    startDesktop({ settings: { ...settings, auto_install: false }, phase: 'ready', ready_version: '0.7.0' })
    const { user } = await openApp('#/settings/updates')
    expect(await screen.findByText(/скачана и проверена\. Установите, когда удобно/)).toBeVisible()
    const install = screen.getByRole('switch', { name: 'Устанавливать обновления автоматически' })
    expect(install).toBeEnabled()
    await user.click(screen.getByRole('switch', { name: 'Проверять и скачивать обновления автоматически' }))
    expect(install).toBeDisabled()
  })
  it('программу поставил администратор — только сообщает о версии', async () => {
    startDesktop({ update_mode: 'notify', available: update })
    await openApp('#/settings/updates')
    expect(await screen.findByText(/Программа установлена администратором на этот компьютер/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Скачать 0.7.0' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Устанавливать обновления автоматически' })).toBeNull()
  })
  it('обновлений для системы нет', async () => {
    startDesktop({ updates_supported: false })
    await openApp('#/settings/updates')
    expect(await screen.findByText(/Для этой системы автоматических обновлений нет/)).toBeVisible()
    expect(await button('Проверить сейчас')).toBeDisabled()
  })
})

describe('отчёты о сбоях', () => {
  const crash = { kind: 'start', version: '0.6.4', os: 'Windows 11', type: 'OSError', frames: ['engine.py:10 main'] }
  it('после запуска предлагает отправить сохранённый отчёт и забывает его', async () => {
    const program = startDesktop({ crashes: [crash] })
    const { user } = await openApp()
    const dialog = within(await screen.findByRole('dialog', { name: 'Произошёл сбой' }))
    expect(dialog.getByRole<HTMLTextAreaElement>('textbox', { name: 'Текст отчёта' }).value).toContain('OSError')
    const link = dialog.getByRole('link', { name: 'Отправить через GitHub' })
    expect(link).toHaveAttribute('href', expect.stringContaining('https://github.com/xop1tt/HR-Assistant/issues/new?'))
    await user.click(link)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Произошёл сбой' })).toBeNull())
    await waitFor(() => expect(program.names()).toContain('crashes-clear'))
  })
  it('выключены — отчёт молча удаляется', async () => {
    server.db.prefs.ui.crash_reports = false
    const program = startDesktop({ crashes: [crash] })
    await openApp()
    await waitFor(() => expect(program.names()).toContain('crashes-clear'))
    expect(screen.queryByRole('dialog', { name: 'Произошёл сбой' })).toBeNull()
  })
  it('ошибка отрисовки: вместо пустого окна — объяснение и «Открыть заново»', async () => {
    const { render } = await import('@testing-library/react')
    const { CrashBoundary } = await import('../src/components/Crash')
    const { page } = await import('./support/setup')
    vi.spyOn(console, 'error').mockImplementation(noop)
    const error = Object.assign(new TypeError("Cannot read properties of undefined (reading 'x')"), { stack: 'at Report (http://localhost/assets/index-1.js:10:5)' })
    const Broken = (): never => { throw error }
    render(<CrashBoundary><Broken /></CrashBoundary>)
    expect(screen.getByRole('heading', { name: 'Интерфейс не смог открыться' })).toBeVisible()
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Текст отчёта' }).value).toContain('TypeError')
    fireEvent.click(screen.getByRole('button', { name: 'Открыть заново' }))
    expect(page.reloads).toBe(1)
  })
})

it('main.tsx запускает программу в #root', async () => {
  vi.resetModules()
  const root = document.createElement('div')
  root.id = 'root'
  document.body.replaceChildren(root)
  await act(async () => { await import('../src/main') })
  await heading(/Анна/)
  expect(root).not.toBeEmptyDOMElement()
  document.body.replaceChildren()
})

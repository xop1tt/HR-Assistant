import { fireEvent, screen, waitFor } from '@testing-library/dom'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { media } from './support/setup'
import { openPage, pageMarkup, tauri } from './support/tauri'
import { noop } from '../src/noop'

// Страницы самой программы до рабочего места: стартовая и настройки (desktop/ui).
afterEach(() => { document.body.replaceChildren(); document.title = ''; delete document.documentElement.dataset.theme })

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name })
const checkbox = (name: RegExp) => screen.getByRole<HTMLInputElement>('checkbox', { name })

describe('стартовая страница', () => {
  const start = (patch: object = {}) => ({
    server_error: '', connecting: true, mode: 'local', settings: { server_url: '', language: 'ru', theme: 'dark' }, local_available: true, ...patch,
  })
  const server = { mode: 'server', settings: { server_url: 'https://hr.example.com', language: 'ru', theme: 'dark' } }

  it('обычный запуск', async () => {
    await openPage('start', start())
    expect(screen.getByRole('heading')).toHaveTextContent('Запускаем программу…')
    expect(screen.getByText('Первый запуск может занять до минуты.')).toBeVisible()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Открыть без обновления' })).toBeNull()
  })
  it('подключение к серверу называет его адрес', async () => {
    await openPage('start', start(server))
    expect(screen.getByRole('heading')).toHaveTextContent('Подключаемся к https://hr.example.com…')
    expect(screen.queryByText(/Первый запуск/)).not.toBeVisible()
  })
  it('обновление перед запуском: проверка, скачивание с пропуском, установка', async () => {
    await openPage('start', start({ startup_check: true, phase: 'checking' }))
    expect(screen.getByRole('heading')).toHaveTextContent('Проверяем обновления…')
    expect(screen.getByText('Если новой версии нет, программа сразу откроется.')).toBeVisible()

    tauri.emit('update-state', start({ startup_check: true, phase: 'downloading', available: null }))
    expect(screen.getByRole('heading')).toHaveTextContent('Скачиваем обновление…')
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('value')

    tauri.emit('update-state', start({ startup_check: true, phase: 'downloading', available: { version: '0.8.0' }, downloaded: 30, total: 120 }))
    expect(screen.getByRole('heading')).toHaveTextContent('Скачиваем обновление 0.8.0…')
    expect(screen.getByRole<HTMLProgressElement>('progressbar').position).toBe(0.25)
    await userEvent.click(button('Открыть без обновления'))
    expect(tauri.calls).toEqual([{ cmd: 'skip_update', args: {} }])

    tauri.emit('update-state', start({ startup_check: true, phase: 'installing', available: { version: '0.8.0' } }))
    expect(screen.getByRole('heading')).toHaveTextContent('Устанавливаем обновление 0.8.0…')
    expect(screen.getByText('Программа закроется и откроется снова уже в новой версии.')).toBeVisible()
    expect(screen.queryByRole('progressbar')).toBeNull()
    tauri.emit('update-state', start({ startup_check: true, phase: 'installing' }))
    expect(screen.getByRole('heading')).toHaveTextContent('Устанавливаем обновление…')
  })
  it('сервер не открылся: причина, повтор и работа на этом компьютере', async () => {
    await openPage('start', start({ ...server, connecting: false, server_error: 'Сервер не отвечает' }))
    expect(screen.getByRole('heading')).toHaveTextContent('Не удалось открыть рабочее место')
    expect(screen.getByText('Сервер не отвечает')).toBeVisible()
    tauri.answer = (cmd) => { if (cmd === 'use_local') throw 'Настройки не сохранились' }
    await userEvent.click(button('Повторить'))
    await userEvent.click(button('Папка журналов'))
    await userEvent.click(button('Работать на этом компьютере'))
    expect(tauri.calls.map((c) => c.cmd)).toEqual(['retry_open', 'open_log_folder', 'use_local'])
    expect(await screen.findByText('Настройки не сохранились')).toBeVisible()
    tauri.emit('update-state', start(server))
    expect(screen.getByText('Настройки не сохранились')).not.toBeVisible()
  })
  it.each([
    ['адрес задал администратор', { locked: { server_url: true } }],
    ['в сборке нет движка', { local_available: false }],
    ['сервер и не был выбран', { mode: 'local' }],
  ])('работа на этом компьютере не предлагается: %s', async (_, patch) => {
    await openPage('start', start({ ...server, connecting: false, server_error: 'Нет связи', ...patch }))
    expect(button('Повторить')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Работать на этом компьютере' })).toBeNull()
  })
})

describe('защита страниц программы (CSP)', () => {
  it.each(['start', 'settings'] as const)('%s: ничего встроенного, ни стилей, ни скриптов', (name) => {
    const doc = pageMarkup(name)
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')
    expect(csp).toContain("default-src 'self'")
    expect(csp).not.toContain('unsafe')
    // Со строгой политикой встроенный стиль молча не применится.
    expect(doc.querySelectorAll('style, [style], script:not([src])')).toHaveLength(0)
  })
})

describe('вид страниц программы', () => {
  const state = (settings: object) => ({ server_error: '', connecting: true, mode: 'local', settings: { server_url: '', ...settings }, local_available: true })

  it('язык и тема меняются на ходу и возвращаются обратно', async () => {
    await openPage('start', state({ language: 'en', theme: 'light' }), { language: 'en', theme: 'light' })
    expect(document.title).toBe('AI Recruiting Assistant')
    expect(document.documentElement).toHaveAttribute('lang', 'en')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('heading')).toHaveTextContent('Starting the app…')
    expect(button('Close')).toBeVisible()

    tauri.emit('update-state', state({ language: 'ru', theme: 'dark' }))
    expect(document.title).toBe('AI-ассистент рекрутера')
    expect(document.documentElement.dataset.theme).toBeUndefined()
    expect(button('Закрыть окно')).toBeVisible()
    expect(screen.getByRole('heading')).toHaveTextContent('Запускаем программу…')
  })
  it('тема «Как в системе» следует за Windows', async () => {
    await openPage('start', state({ language: 'ru', theme: 'system' }))
    expect(document.documentElement.dataset.theme).toBeUndefined()
    media.set('(prefers-color-scheme: light)', true)
    expect(document.documentElement.dataset.theme).toBe('light')
  })
  it('кнопки окна', async () => {
    await openPage('start', state({}))
    tauri.answer = () => { throw new Error('окно уже закрыто') }
    await userEvent.click(button('Свернуть окно'))
    await userEvent.click(button('Развернуть или восстановить окно'))
    await userEvent.click(button('Закрыть окно'))
    expect(tauri.calls).toEqual(['minimize', 'maximize', 'close'].map((op) => ({ cmd: 'window_control', args: { op } })))
  })
})

describe('настройки программы', () => {
  const settings = { server_url: '', channel: 'stable', auto_download: true, auto_install: false, language: 'ru', theme: 'dark' }
  const unlocked = { server_url: false, channel: false, updates: false, auto_download: false, auto_install: false, proxy: false }
  const base = {
    app_version: '0.7.0', settings, updates_supported: true, install_label: 'Установить и перезапустить', phase: 'idle', available: null, error: '', last_check: null,
    downloaded: 0, total: null, ready_version: null, server_error: '', connecting: false, mode: 'local', local_available: true, update_mode: 'auto', locked: unlocked,
    managed: false, log_dir: 'C:\\Logs',
  }
  type State = Omit<typeof base, 'last_check'> & { last_check: number | null }
  const open = async (patch: object = {}) => {
    await openPage('settings', { ...base, ...patch })
    // Настройки сохраняются так же, как в программе: ответ — новое состояние.
    tauri.answer = (cmd, args) => (cmd === 'save_settings' ? { ...base, ...patch, settings: args.settings } : undefined)
  }
  const update = (patch: Partial<Record<keyof State, unknown>>) => tauri.emit('update-state', { ...base, ...patch })
  const saved = () => tauri.calls.filter((c) => c.cmd === 'save_settings').map((c) => c.args.settings)
  const refuse = (cmd: string, text: string) => { tauri.answer = (c) => (c === cmd ? Promise.reject(text) : undefined) }

  it('показывает версию, режим, канал и папку журналов', async () => {
    await open()
    expect(screen.getByText('0.7.0')).toBeVisible()
    expect(screen.getByText('C:\\Logs')).toBeVisible()
    expect(radio(/На этом компьютере/)).toBeChecked()
    expect(radio(/Стабильные/)).toBeChecked()
    expect(checkbox(/Скачивать обновления/)).toBeChecked()
    expect(checkbox(/Устанавливать скачанное/)).not.toBeChecked()
    expect(screen.getByText('Ещё не проверялось')).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'Адрес сервера' })).toBeNull()
  })
  it('переход на сервер компании и обратно', async () => {
    await open()
    await userEvent.click(radio(/Сервер компании/))
    expect(saved()).toEqual([]) // адреса ещё нет, сохранять нечего
    const url = screen.getByRole('textbox', { name: 'Адрес сервера' })
    expect(url).toHaveFocus()
    await userEvent.type(url, 'https://hr.example.com')
    update({}) // программа прислала состояние, пока человек печатает: текст не пропадает
    expect(url).toHaveValue('https://hr.example.com')
    await userEvent.click(button('Подключиться'))
    await userEvent.click(radio(/На этом компьютере/))
    expect(saved()).toEqual([{ ...settings, server_url: 'https://hr.example.com' }, { ...settings, server_url: '' }])
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Адрес сервера' })).toBeNull())
  })
  it('сервер не открылся', async () => {
    await open({ mode: 'server', settings: { ...settings, server_url: 'https://hr.example.com' }, server_error: 'Нет связи' })
    expect(screen.getByText('Нет связи')).toBeVisible()
    await userEvent.click(button('Повторить'))
    expect(tauri.calls).toEqual([{ cmd: 'retry_open', args: {} }])
    update({ mode: 'server', server_error: 'Нет связи', connecting: true })
    expect(screen.getByText('Открываем рабочее место…')).toBeVisible()
    expect(button('Подключиться')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
  })
  it('бета включается только после подтверждения', async () => {
    await open()
    await userEvent.click(radio(/Beta/))
    expect(radio(/Стабильные/)).toBeChecked()
    expect(button('Перейти на Beta')).toHaveFocus()
    await userEvent.click(button('Остаться на стабильном'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(saved()).toEqual([])

    await userEvent.click(radio(/Beta/))
    await userEvent.click(button('Перейти на Beta'))
    await waitFor(() => expect(radio(/Beta/)).toBeChecked())
    await userEvent.click(radio(/Стабильные/)) // обратно — без вопросов
    expect(saved()).toEqual([{ ...settings, channel: 'beta' }, { ...settings, channel: 'stable' }])
  })
  it('автоматические обновления', async () => {
    await open()
    await userEvent.click(checkbox(/Устанавливать скачанное/))
    await waitFor(() => expect(checkbox(/Устанавливать скачанное/)).toBeEnabled())
    await userEvent.click(checkbox(/Скачивать обновления/))
    expect(saved()).toEqual([{ ...settings, auto_install: true }, { ...settings, auto_install: true, auto_download: false }])
    // Без скачивания устанавливать нечего.
    await waitFor(() => expect(checkbox(/Скачивать обновления/)).toBeEnabled())
    expect(checkbox(/Устанавливать скачанное/)).toBeDisabled()
  })
  it('настройки не сохранились: причина видна, значение прежнее', async () => {
    await open()
    refuse('save_settings', 'Файл настроек занят')
    await userEvent.click(checkbox(/Скачивать обновления/))
    expect(await screen.findByText('Файл настроек занят')).toBeVisible()
    expect(checkbox(/Скачивать обновления/)).toBeChecked()
    expect(checkbox(/Скачивать обновления/)).toBeEnabled()
  })
  it('обновление: проверка, скачивание, установка', async () => {
    await open()
    await userEvent.click(button('Проверить сейчас'))
    update({ phase: 'checking' })
    expect(screen.getByText('Проверяем канал…')).toBeVisible()
    expect(button('Проверить сейчас')).toBeDisabled()

    update({ available: { version: '0.8.0', notes: '## Новое\n- **Поиск** по резюме', date: null }, last_check: 1_781_000_000 })
    expect(screen.getByText('Доступна версия 0.8.0.')).toBeVisible()
    expect(document.getElementById('notes')).toHaveTextContent('Что нового: Новое - Поиск по резюме')
    expect(screen.getByText(/^Последняя проверка: \d/)).toBeVisible()
    await userEvent.click(button('Скачать'))
    expect(tauri.calls).toEqual([{ cmd: 'check_now', args: { download: false } }, { cmd: 'check_now', args: { download: true } }])

    update({ phase: 'downloading', available: { version: '0.8.0', notes: null, date: null }, downloaded: 50, total: 200 })
    expect(screen.getByText('Скачиваем 0.8.0 и сверяем контрольную сумму…')).toBeVisible()
    expect(screen.getByRole<HTMLProgressElement>('progressbar').position).toBe(0.25)
    update({ phase: 'downloading' })
    expect(screen.getByText('Скачиваем обновление и сверяем контрольную сумму…')).toBeVisible()

    update({ phase: 'ready', ready_version: '0.8.0' })
    expect(screen.getByText(/Версия 0\.8\.0 скачана, контрольная сумма SHA-256 совпала/)).toBeVisible()
    update({ phase: 'ready', ready_version: '0.8.0', settings: { ...settings, auto_install: true } })
    expect(screen.getByText(/Установится, когда вы закроете программу/)).toBeVisible()
    refuse('install_update', 'Нет места на диске')
    await userEvent.click(button('Установить и перезапустить'))
    expect(await screen.findByText('Нет места на диске')).toBeVisible()
    update({ phase: 'installing', install_label: '' })
    expect(screen.getByText('Запускаем установку…')).toBeVisible()
  })
  it.each([
    [{ available: { version: '0.8.0-beta.2', notes: null, date: null } }, 'Доступна версия 0.8.0-beta.2 (Beta).'],
    [{ last_check: 1_781_000_000 }, 'Установлена последняя версия канала.'],
    [{ error: 'Канал недоступен' }, 'Канал недоступен'],
    [{ updates_supported: false }, /Для этой системы автоматических обновлений нет/],
    [{ local_available: false, mode: 'server' }, /В этой сборке нет локального движка/],
  ])('состояние %o', async (patch, text) => {
    await open(patch)
    expect(screen.getByText(text)).toBeVisible()
  })
  it('заданное администратором изменить нельзя', async () => {
    const locked = { server_url: true, channel: true, updates: true, auto_download: true, auto_install: true, proxy: true }
    await open({ managed: true, locked, mode: 'server', update_mode: 'off', updates_supported: false })
    expect(screen.getByText(/Часть настроек задаёт администратор компании/)).toBeVisible()
    expect(screen.getByText('Автоматические обновления выключены администратором компании.')).toBeVisible()
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Адрес сервера' })).toBeDisabled()
    expect(radio(/Сервер компании/).closest('label')).toHaveAttribute('title', 'Задано администратором компании')
    expect(screen.queryByText(/Для этой системы автоматических обновлений нет/)).not.toBeVisible()
    update({}) // политику сняли
    expect(radio(/Сервер компании/).closest('label')).not.toHaveAttribute('title')
  })
  it('установка на компьютер администратором: программа только сообщает о версии', async () => {
    await open({ update_mode: 'notify', available: { version: '0.8.0', notes: null, date: null } })
    expect(screen.getByText(/она сообщит о новой версии, а установит её администратор/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /Скачивать обновления/ })).toBeNull()
  })
  it('отказ программы виден на странице', async () => {
    await open()
    await userEvent.click(button('Вернуться к работе'))
    expect(tauri.calls).toEqual([{ cmd: 'retry_open', args: {} }])
    refuse('open_log_folder', 'Папка журналов не найдена')
    await userEvent.click(button('Открыть папку журналов'))
    expect(await screen.findByText('Папка журналов не найдена')).toBeVisible()
  })
  it('пока состояние не пришло, ничего не сохраняется', async () => {
    await openPage('settings', new Promise(noop))
    for (const r of document.querySelectorAll('input')) fireEvent.change(r)
    refuse('open_log_folder', 'ошибка')
    await userEvent.click(button('Открыть папку журналов'))
    expect(tauri.calls).toEqual([{ cmd: 'open_log_folder', args: {} }])
  })
})

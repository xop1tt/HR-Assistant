import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { answer, at, button, heading, openApp, press } from './support/app'
import { startDesktop, stopDesktop } from './support/desktop'
import { provider } from './support/data'
import { reply, server } from './support/server'
import { must } from './support/must'

type User = Awaited<ReturnType<typeof openApp>>['user']
const GIGA_KEY = `${'QUJD'.repeat(8)}==` // не ключ: повторяющиеся буквы
const YANDEX_KEY = `AQVN${'test'.repeat(6)}`
const row = async (name: string) => within(must((await screen.findByText(name, { selector: '.ai-accounts .b' })).closest('tr')))
const box = (name: string | RegExp) => screen.findByRole('dialog', { name })
const save = async (user: User) => {
  await press(user, 'Сохранить')
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Несохранённые изменения' })).toBeNull())
}
/** «Добавить провайдера» → выбранный провайдер. */
async function connectTo(title: string, hash = '#/settings/ai') {
  const { user } = await openApp(hash)
  await waitFor(async () => expect(await button('Добавить провайдера')).toBeEnabled())
  await press(user, 'Добавить провайдера')
  const flow = within(await box('Добавить провайдера'))
  await user.click(flow.getByRole('button', { name: new RegExp(`^${title}`) }))
  return { user, flow }
}
const keyField = () => must(document.querySelector<HTMLInputElement>('.connect input[type=password]'))

describe('что сейчас работает', () => {
  it('свои модели', async () => {
    await openApp('#/settings/ai')
    expect(await screen.findByText(/ИИ подключён: быстрая модель — GigaChat · GigaChat-2; умная модель — GigaChat · GigaChat-2-Max\./u)).toBeVisible()
  })
  it('модели сервера, демонстрационный режим и ничего', async () => {
    Object.assign(server.db.ai, { source: 'server', roles: {}, server_roles: { strong: { provider: 'GigaChat', model: 'GigaChat-2' } } })
    const first = await openApp('#/settings/ai')
    expect(await screen.findByText(/Сейчас работают модели сервера: умная — GigaChat · GigaChat-2/u)).toBeVisible()
    first.unmount()
    server.db.ai.server_roles = { strong: { provider: 'mock', model: 'keywords' } }
    const second = await openApp('#/settings/ai')
    expect(await screen.findByText('Сейчас работает демонстрационный режим.')).toBeVisible()
    second.unmount()
    server.db.ai.server_roles = {}
    await openApp('#/settings/ai')
    expect(await screen.findByText(/Резюме не оцениваются\. Добавьте провайдера/)).toBeVisible()
  })
  it('настройки не загрузились', async () => {
    server.on('GET /ai/settings', () => reply(500, 'Настройки ИИ недоступны'))
    await openApp('#/settings/ai')
    expect(await screen.findByText('Настройки ИИ недоступны')).toBeVisible()
  })
  it('без ключа шифрования на сервере предупреждает, что ключи негде хранить', async () => {
    server.db.ai.secret_ready = false
    await openApp('#/settings/ai')
    expect(await screen.findByText(/на сервере не задан HRA_SECRET_KEY/)).toBeVisible()
  })
})

describe('роли моделей', () => {
  it('зарубежного провайдера нельзя выбрать, пока резюме отправляются только в Россию', async () => {
    const { user } = await openApp('#/settings/ai')
    const pick = await screen.findByLabelText('Провайдер: Запасная')
    expect(within(pick).getByRole('option', { name: 'OpenAI (за рубежом)' })).toBeDisabled()
    await user.click(screen.getByRole('radio', { name: /^В любую страну/ }))
    expect(within(pick).getByRole('option', { name: 'OpenAI (недоступен)' })).toBeEnabled()
    await user.selectOptions(pick, 'OpenAI (недоступен)')
    await user.click(screen.getByRole('radio', { name: /^Только в Россию/ }))
    await user.selectOptions(await screen.findByLabelText('Модель: Запасная'), 'GigaChat-2-Pro')
    await press(user, 'Сохранить')
    expect(await screen.findByText(/«Запасная» модель работает за границей/u)).toBeVisible()
    expect(server.calls('PUT /ai/settings')).toHaveLength(0)
    await user.click(screen.getByRole('radio', { name: /^В любую страну/ }))
    await user.click(screen.getByRole('radio', { name: /^Точнее/ }))
    await save(user)
    expect(server.sent('PUT /ai/settings')).toMatchObject({ pd_policy: 'any', preset: 'quality', monthly_budget: 5000,
      roles: { fast: { provider_id: 'p1', model: 'GigaChat-2' }, strong: { provider_id: 'p1' }, fallback: { provider_id: 'p2', model: 'GigaChat-2-Pro' } },
      prices: { 'GigaChat-2': { in: 200, out: 200 }, 'GigaChat-2-Pro': { in: 0, out: 0 } } })
  })
  it('без названия модели не сохраняет; роль снимается пустым провайдером', async () => {
    server.db.models = { ok: true, models: [], message: 'Провайдер не отдаёт список' }
    const { user } = await openApp('#/settings/ai')
    const name = await screen.findByLabelText('Модель: Быстрая')
    expect((await screen.findAllByText(/Провайдер не отдаёт список/))[0]).toBeVisible()
    await user.clear(name)
    await press(user, 'Сохранить')
    expect(await screen.findByText('Впишите название модели в строке «Быстрая»')).toBeVisible()
    await user.selectOptions(screen.getByLabelText('Провайдер: Быстрая'), 'модель сервера')
    expect(name).toBeDisabled()
    await save(user)
    expect((server.sent('PUT /ai/settings') as { roles: object }).roles).toEqual({ strong: { provider_id: 'p1', model: 'GigaChat-2-Max' } })
  })
  it('модель можно вписать вручную и вернуться к списку', async () => {
    const { user } = await openApp('#/settings/ai')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Модель: Умная' }), 'Другая — вписать название…')
    const name = screen.getByRole('textbox', { name: 'Модель: Умная' })
    await user.clear(name)
    await user.type(name, 'GigaChat-3')
    await press(user, 'Выбрать из списка')
    expect(screen.getByRole('combobox', { name: 'Модель: Умная' })).toHaveValue('GigaChat-2')
  })
  it('проверка связи показывает ответ модели и ошибку', async () => {
    const { user } = await openApp('#/settings/ai')
    const line = async (role: string) => within(must((await screen.findByLabelText(`Провайдер: ${role}`)).closest('tr')))
    await user.click((await line('Быстрая')).getByRole('button', { name: 'Проверить' }))
    expect(await screen.findByText('Отвечает, 0,8 с')).toHaveClass('tag-good-fg')
    server.on('POST /ai/providers/:id/test', () => reply(502, 'Провайдер отвечает ошибкой 500'))
    await user.click((await line('Умная')).getByRole('button', { name: 'Проверить' }))
    expect(await screen.findByText('Провайдер отвечает ошибкой 500')).toHaveClass('tag-bad-fg')
    expect((await line('Запасная')).getByRole('button', { name: 'Проверить' })).toBeDisabled()
  })
  it('список моделей обновляется по просьбе; ошибка списка видна', async () => {
    server.on('GET /ai/providers/:id/models', () => reply(502, 'Список не пришёл'))
    const { user } = await openApp('#/settings/ai')
    expect((await screen.findAllByText('Список не пришёл'))[0]).toBeVisible()
    server.on('GET /ai/providers/:id/models', () => server.db.models)
    await user.click(must(screen.getAllByRole('button', { name: 'Обновить список' })[0]))
    expect((await screen.findAllByText(/3 модели у провайдера/))[0]).toBeVisible()
  })
})

describe('учётные записи провайдеров', () => {
  it('изменить: ключ пустым полем не затирается', async () => {
    const { user } = await openApp('#/settings/ai')
    await user.click((await row('YandexGPT')).getByRole('button', { name: 'Изменить' }))
    const form = within(await box('Провайдер «YandexGPT»'))
    await user.clear(form.getByLabelText('Название в списке'))
    await user.type(form.getByLabelText('Название в списке'), 'Яндекс для отдела')
    await user.clear(form.getByLabelText(/^Код каталога/))
    await user.type(form.getByLabelText(/^Код каталога/), 'b1gnew')
    await user.click(form.getByRole('button', { name: 'Для опытных' }))
    await user.selectOptions(form.getByLabelText('Где провайдер обрабатывает данные'), 'за рубежом')
    fireEvent.change(form.getByLabelText('Сколько резюме разбирать одновременно'), { target: { value: '500' } })
    await user.click(form.getByRole('checkbox', { name: /формате JSON/ }))
    await user.click(form.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Провайдер «YandexGPT»' })).toBeNull())
    expect(server.sent('PUT /ai/providers/p3')).toMatchObject({ name: 'Яндекс для отдела', api_key: '', options: { folder_id: 'b1gnew' }, region: 'foreign', max_concurrency: 64, json_mode: true })
    expect(await row('Яндекс для отдела')).toBeDefined()
  })
  it('второй ключ того же провайдера получает номер в названии', async () => {
    const { user } = await openApp('#/settings/ai')
    await waitFor(async () => (await row('GigaChat')).getByRole('button', { name: 'Ещё ключ' }))
    await user.click((await row('GigaChat')).getByRole('button', { name: 'Ещё ключ' }))
    const form = within(await box('Новый провайдер: GigaChat'))
    expect(form.getByLabelText('Название в списке')).toHaveValue('GigaChat 2')
    await user.click(form.getByRole('radio', { name: /^Компания/ }))
    server.on('POST /ai/providers', () => reply(400, 'Ключ не подошёл'))
    await user.type(form.getByLabelText(/^API-ключ/), GIGA_KEY)
    await user.click(form.getByRole('button', { name: 'Добавить' }))
    expect(await form.findByRole('alert')).toHaveTextContent('Ключ не подошёл')
    expect(server.sent('POST /ai/providers')).toMatchObject({ api_key: GIGA_KEY, options: { scope: 'GIGACHAT_API_CORP' }, base_url: 'https://gigachat.test/api/v1' })
  })
  it('отключить — после подтверждения; занятого провайдера сервер не отдаёт', async () => {
    const { user } = await openApp('#/settings/ai')
    await user.click((await row('OpenAI')).getByRole('button', { name: 'Отключить' }))
    await answer(user, 'Отключить «OpenAI»?', 'Отключить')
    await waitFor(() => expect(server.db.ai.providers.map((p) => p.id)).toEqual(['p1', 'p3']))
    server.on('DELETE /ai/providers/:id', () => reply(409, 'Провайдер занят'))
    await user.click((await row('GigaChat')).getByRole('button', { name: 'Отключить' }))
    await answer(user, 'Отключить «GigaChat»?', 'Отключить')
    expect(await screen.findByText('Провайдер занят')).toBeVisible()
  })
  it('вручную: свой сервис с адресом', async () => {
    const { user } = await openApp('#/settings/ai')
    await waitFor(async () => expect(await button('Добавить провайдера')).toBeEnabled())
    await press(user, 'Добавить провайдера')
    await press(user, 'Заполнить все поля вручную')
    const pick = within(await box('Какой провайдер добавить вручную?'))
    expect(pick.getByRole('button', { name: /^Ollama/ })).toHaveTextContent('нужна настройка сервера')
    await user.click(pick.getByRole('button', { name: /^Другой сервис/ }))
    const form = within(await box('Новый провайдер'))
    const url = form.getByLabelText(/^Адрес API/)
    await user.clear(url)
    await user.type(url, 'https://llm.romashka.test/v1')
    await user.click(form.getByRole('button', { name: 'Добавить' }))
    expect(await row('Другой сервис')).toBeDefined()
    expect(server.sent('POST /ai/providers')).toMatchObject({ base_url: 'https://llm.romashka.test/v1', template: 'custom' })
  })
})

describe('подключение по шагам', () => {
  it('ключ → «Подключить» → готово', async () => {
    const { user, flow } = await connectTo('GigaChat')
    expect(flow.getByRole('link', { name: 'Открыть страницу ключа' })).toHaveAttribute('href', 'https://developers.sber.test/key')
    await user.click(flow.getByRole('radio', { name: 'Компания' }))
    await user.type(keyField(), GIGA_KEY)
    await user.click(flow.getByRole('button', { name: 'Подключить' }))
    expect(await flow.findByText('GigaChat подключён.')).toBeVisible()
    expect(server.sent('POST /ai/quick-connect')).toEqual({ template: 'gigachat', api_key: GIGA_KEY, options: { scope: 'GIGACHAT_API_CORP' }, base_url: '', name: '', use_now: true })
    await user.click(flow.getByRole('button', { name: 'Готово' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Добавить провайдера' })).toBeNull())
    expect(server.calls('PUT /ai/settings')).toHaveLength(0)
  })
  it('другую модель сначала проверяет, потом сохраняет', async () => {
    const { user, flow } = await connectTo('GigaChat')
    await user.type(keyField(), GIGA_KEY)
    await user.click(flow.getByRole('button', { name: 'Подключить' }))
    await user.selectOptions(await flow.findByLabelText('Умная модель'), 'GigaChat-2-Pro')
    server.on('POST /ai/providers/:id/test', (c) => ({ ok: (c.body as { model: string }).model !== 'GigaChat-2-Pro', message: 'нет доступа' }))
    await user.click(flow.getByRole('button', { name: 'Сохранить выбор' }))
    expect(await flow.findByText('Модель GigaChat-2-Pro не ответила: нет доступа')).toBeVisible()
    expect(server.calls('PUT /ai/settings')).toHaveLength(0)
    server.on('POST /ai/providers/:id/test', () => ({ ok: true, message: '' }))
    await user.click(flow.getByRole('button', { name: 'Сохранить выбор' }))
    await waitFor(() => expect(server.sent('PUT /ai/settings')).toMatchObject({ roles: { strong: { provider_id: 'p1', model: 'GigaChat-2-Pro' } }, monthly_budget: 5000 }))
  })
  it.each([
    ['folder_id', 'Нет такого каталога', 'tag-bad-fg'], ['key', 'Ключ отозван', 'tag-bad-fg'],
    ['', 'Провайдер не отвечает', 'error-box'], ['url', 'Адрес не открывается', 'error-box'], // поле адреса скрыто — ошибка общая
  ])('ошибка поля «%s» показывается у него', async (field, message, look) => {
    server.on('POST /ai/quick-connect', () => ({ ok: false, field, message }))
    const { user, flow } = await connectTo('YandexGPT')
    await user.type(keyField(), YANDEX_KEY)
    await user.type(flow.getByLabelText(/^Код каталога/), 'b1gbad')
    await user.click(flow.getByRole('button', { name: 'Подключить' }))
    const alert = await flow.findByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(alert).toHaveClass(look)
    expect(flow.getByRole('button', { name: 'Подключить' })).toBeEnabled()
  })
  it('свой сервер: нужен адрес, ключ не обязателен', async () => {
    const { user, flow } = await connectTo('Ollama')
    const url = flow.getByLabelText(/^Адрес сервера/)
    expect(url).toHaveValue('')
    expect(url).toHaveAttribute('placeholder', 'http://ai.example.com:11434/v1')
    expect(keyField()).not.toBeRequired()
    await user.type(url, 'http://10.0.0.7:11434/v1')
    await user.click(flow.getByRole('button', { name: 'Для опытных' }))
    await user.type(flow.getByLabelText(/^Название в списке/), 'Сервер в подвале')
    await user.click(flow.getByRole('checkbox', { name: 'Сразу анализировать резюме через этого провайдера' }))
    server.db.quickConnect = { ok: true, message: 'Подключено', provider: provider('p1'), used: false } as typeof server.db.quickConnect
    await user.click(flow.getByRole('button', { name: 'Подключить' }))
    expect(await flow.findByText(/Поменять модели можно в/)).toBeVisible()
    expect(server.sent('POST /ai/quick-connect')).toMatchObject({ base_url: 'http://10.0.0.7:11434/v1', name: 'Сервер в подвале', use_now: false, api_key: '' })
  })
  it('кнопка «Вставить» объясняет, что оказалось в буфере обмена', async () => {
    const { user, flow } = await connectTo('YandexGPT')
    await user.click(flow.getByRole('button', { name: 'Вставить' }))
    expect(await flow.findByText('В буфере обмена пусто. Скопируйте ключ на странице провайдера.')).toBeVisible()
    await navigator.clipboard.writeText('просто текст')
    await user.click(flow.getByRole('button', { name: 'Вставить' }))
    expect(await flow.findByText(/Это не похоже на ключ этого провайдера/)).toBeVisible()
    vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new Error('denied'))
    await user.click(flow.getByRole('button', { name: 'Вставить' }))
    expect(await flow.findByText(/Программе не дали доступ к буферу обмена/)).toBeVisible()
  })
  it('вернулись со страницы провайдера — ключ подставился сам', async () => {
    const { user, flow } = await connectTo('GigaChat')
    await navigator.clipboard.writeText('не ключ')
    // Доступ к буферу без нажатия на ссылку не спрашивается.
    const read = vi.spyOn(navigator.clipboard, 'readText')
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(() => Promise.resolve())
    expect(read).not.toHaveBeenCalled()
    await user.click(flow.getByRole('link', { name: 'Открыть страницу ключа' }))
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(() => Promise.resolve())
    expect(keyField()).toHaveValue('')
    await navigator.clipboard.writeText(` ${GIGA_KEY}\n`)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(await flow.findByText(/Ключ подставлен из буфера обмена/)).toBeVisible()
    expect(keyField()).toHaveValue(GIGA_KEY)
    await user.click(flow.getByRole('button', { name: 'Выбрать другого' }))
    expect(flow.getByRole('button', { name: /^Ollama/ })).toBeVisible()
  })
})

describe('окно ключа в программе', () => {
  afterEach(stopDesktop)
  it('забирает ключ и код каталога и закрывается, когда получено всё', async () => {
    const program = startDesktop()
    const { user, flow } = await connectTo('YandexGPT')
    await user.click(flow.getByRole('link', { name: 'Открыть страницу ключа' }))
    await waitFor(() => expect(program.last('browse')).toEqual({ url: 'https://aistudio.yandex.test/' }))
    act(() => must(window.__hraDesktopKey)('случайный текст'))
    expect(keyField()).toHaveValue('')
    act(() => must(window.__hraDesktopKey)(YANDEX_KEY))
    expect(await flow.findByText(/Теперь скопируйте там код каталога/)).toBeVisible()
    expect(program.names()).not.toContain('browse-close')
    act(() => must(window.__hraDesktopKey)('b1gabcdefghij12345'))
    expect(await flow.findByText(/Всё получено со страницы провайдера/)).toBeVisible()
    await waitFor(() => expect(program.names()).toContain('browse-close'))
    await user.click(flow.getByRole('button', { name: 'Выбрать другого' }))
    expect(window.__hraDesktopKey).toBeUndefined()
  })
  it('старая программа окна не знает — страница открывается в браузере', async () => {
    const program = startDesktop()
    program.errors.browse = 'Неизвестная команда'
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { user, flow } = await connectTo('YandexGPT')
    await user.click(flow.getByRole('link', { name: 'Открыть страницу ключа' }))
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://aistudio.yandex.test/', '_blank', 'noopener'))
    act(() => must(window.__hraDesktopKey)('b1gabcdefghij12345'))
    expect(await flow.findByText('Код каталога получен. Теперь скопируйте ключ.')).toBeVisible()
  })
})

describe('бюджеты и лимиты', () => {
  it('показывает расход и сохраняет ограничения вместе с остальными настройками', async () => {
    const { user } = await openApp('#/settings/ai-limits')
    expect(await screen.findByRole('img', { name: 'Потрачено 25% месячного бюджета' })).toBeVisible()
    expect(screen.getByText('1,6 млн')).toBeVisible()
    expect(await screen.findByRole('row', { name: /^Отчёт по кандидату/ })).toHaveTextContent(/1\s200 ₽/u)
    expect(screen.getByRole('row', { name: /^other_task/ })).toBeVisible()
    fireEvent.change(screen.getByLabelText(/^Бюджет на месяц/), { target: { value: '-5' } })
    fireEvent.change(screen.getByLabelText(/^Предупредить при расходе/), { target: { value: '300' } })
    fireEvent.change(screen.getByLabelText(/^Резюме в сутки/), { target: { value: '7' } })
    fireEvent.change(screen.getByLabelText('Цена входа GigaChat-2-Max'), { target: { value: '1950' } })
    fireEvent.change(screen.getByLabelText('Цена выхода GigaChat-2-Max'), { target: { value: '1950.5' } })
    await save(user)
    expect(server.sent('PUT /ai/settings')).toMatchObject({ monthly_budget: 0, warn_percent: 100, user_daily_limit: 7, preset: 'balanced',
      prices: { 'GigaChat-2-Max': { in: 1950, out: 1950.5 }, 'GigaChat-Pro': { in: 1500, out: 1500 } } })
  })
})

describe('предупреждение над рабочими экранами', () => {
  it('бюджет на исходе, исчерпан и суточный лимит', async () => {
    Object.assign(server.db.budget, { percent: 85, spent: 4250, warn: true })
    const app = await openApp()
    expect(await screen.findByText(/Потрачено 85% месячного бюджета на ИИ/)).toBeVisible()
    await press(app.user, 'Бюджеты и лимиты')
    await at('#/settings/ai-limits')
    app.unmount()
    Object.assign(server.db.budget, { percent: 104, exceeded: true, used_24h: 100 })
    server.db.owner.role = 'recruiter'
    await openApp('#/')
    expect(await screen.findByText('Месячный бюджет на ИИ исчерпан: новые резюме не анализируются.')).toBeVisible()
    expect(screen.getByText(/Ваш лимит на сутки исчерпан: 100 из 100 анализов/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Бюджеты и лимиты' })).toBeNull()
  })
  it('без ИИ ведёт владельца подключать', async () => {
    server.db.aiStatus.roles = {}
    const { user } = await openApp()
    await press(user, 'Подключить ИИ')
    await at('#/settings/ai')
    expect(await heading(/^ИИ/)).toBeVisible()
  })
})

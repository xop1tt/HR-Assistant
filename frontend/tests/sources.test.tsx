import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { answer, at, button, choose, openApp, press, toast } from './support/app'
import { source } from './support/data'
import { page } from './support/setup'
import { reply, server } from './support/server'
import { must } from './support/must'

type User = Awaited<ReturnType<typeof openApp>>['user']
const box = async (name: string | RegExp) => within(await screen.findByRole('dialog', { name }))
const row = async (name: string) => within(must((await screen.findByText(name, { selector: '.ai-accounts .b' })).closest('tr')))
const act = async (user: User, name: string, action: string) => user.click((await row(name)).getByRole('button', { name: action }))

describe('настройки площадок', () => {
  it('показывает работодателя, доступ и чего подключить нельзя', async () => {
    await openApp('#/settings/sources')
    const hh = await row('hh.ru')
    expect(hh.getByText('ООО «Ромашка»')).toBeVisible()
    expect(hh.getByText('500 просмотров')).toBeVisible()
    expect(hh.getByText('подключена')).toHaveClass('bd-good')
    expect((await row('SuperJob')).getByText('SuperJob · выключена')).toBeVisible()
    expect(screen.getByText(/подключить нельзя: нет открытого API/)).toBeVisible()
    expect(screen.getAllByRole('link', { name: 'Регистрация приложения' })[0]).toHaveAttribute('href', 'https://dev.hh.test/')
  })
  it('новая площадка: выбрать, заполнить, сохранить', async () => {
    const { user } = await openApp('#/settings/sources')
    await waitFor(async () => expect(await button('Добавить площадку')).toBeEnabled())
    await press(user, 'Добавить площадку')
    await user.click((await box('Какую площадку подключить?')).getByRole('button', { name: /^hh\.ru/ }))
    const form = await box('Новая площадка: hh.ru')
    expect(form.getByLabelText(/^Название/)).toHaveValue('hh.ru 2') // имя «hh.ru» уже занято
    await user.type(form.getByLabelText('Client ID'), ' app-7 ')
    await user.type(form.getByLabelText(/^Client Secret/), 'секрет')
    await user.type(form.getByLabelText(/^Почта для связи/), 'hr@romashka.test')
    await user.type(form.getByLabelText(/^Регион поиска/), '1')
    await user.click(form.getByRole('radio', { name: 'только администраторы' }))
    await user.click(form.getByRole('checkbox', { name: 'Показывать площадку рекрутерам при поиске' }))
    server.on('POST /sources', () => reply(400, 'Неверный Client ID'))
    await user.click(form.getByRole('button', { name: 'Добавить' }))
    expect(await form.findByRole('alert')).toHaveTextContent('Неверный Client ID')
    expect(server.sent('POST /sources')).toEqual({ kind: 'hh', name: 'hh.ru 2', enabled: false, client_id: 'app-7', client_secret: 'секрет', redirect_uri: 'http://localhost:3000/',
      options: { contact_email: 'hr@romashka.test', default_area: '1', contacts: 'admin' } })
  })
  it('единственная доступная площадка выбирается сразу', async () => {
    server.db.sourceCatalog.available.pop()
    server.db.sources = []
    const { user } = await openApp('#/settings/sources')
    expect(await screen.findByText('Площадки пока не подключены.')).toBeVisible()
    await press(user, 'Добавить площадку')
    const form = await box('Новая площадка: hh.ru')
    expect(form.getByLabelText(/^Название/)).toHaveValue('hh.ru')
    await user.click(form.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog', { name: 'Новая площадка: hh.ru' })).toBeNull()
  })
  it('изменение: ключ пустым полем не затирается', async () => {
    const { user } = await openApp('#/settings/sources')
    await waitFor(async () => expect(await button('Добавить площадку')).toBeEnabled())
    await act(user, 'SuperJob', 'Изменить')
    const form = await box('Учётная запись «SuperJob»')
    expect(form.getByLabelText(/^Secret key/)).not.toBeRequired()
    expect(form.queryByLabelText(/^Почта для связи/)).toBeNull()
    await user.clear(form.getByLabelText(/^Адрес возврата/))
    await user.type(form.getByLabelText(/^Адрес возврата/), 'https://hr.romashka.test/')
    await user.click(form.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(server.sent('PUT /sources/s2')).toMatchObject({ client_secret: '', redirect_uri: 'https://hr.romashka.test/' }))
  })
  it('вход уводит на площадку и запоминает, куда вернуться', async () => {
    const { user } = await openApp('#/settings/sources')
    await act(user, 'SuperJob', 'Войти на площадке')
    await waitFor(() => expect(page.assigned).toEqual(['https://hh.ru/oauth/authorize?state=hra1.x']))
    expect(sessionStorage.getItem('hra.sources.return')).toBe('#/settings/sources')
  })
  it('проверка доступа, отключение и удаление', async () => {
    const { user } = await openApp('#/settings/sources')
    await act(user, 'hh.ru', 'Проверить')
    await toast('Вход действует, доступ проверен')
    server.on('POST /sources/:id/check', () => ({ ...must(server.db.sources[0]), status: 'error', status_error: 'Доступ к базе закончился' }))
    await act(user, 'hh.ru', 'Проверить')
    await toast('Доступ к базе закончился')
    expect((await row('hh.ru')).getByText('нужно внимание')).toBeVisible()
    await act(user, 'hh.ru', 'Отключить')
    await answer(user, 'Отключить «hh.ru»?', 'Отключить')
    await waitFor(async () => (await row('hh.ru')).getByText('не подключена'))
    await act(user, 'hh.ru', 'Удалить')
    await answer(user, 'Удалить учётную запись «hh.ru»?', 'Отмена')
    expect(server.db.sources).toHaveLength(2)
    server.on('DELETE /sources/:id', () => reply(500, 'Не удалось'))
    await act(user, 'hh.ru', 'Удалить')
    await answer(user, 'Удалить учётную запись «hh.ru»?', 'Удалить')
    await toast('Не удалось')
    expect(await row('hh.ru')).toBeDefined()
  })
  it('вход можно завершить вручную адресом из строки браузера', async () => {
    const { user } = await openApp('#/settings/sources')
    await press(user, 'Завершить вход вручную')
    const form = await box('Завершить вход на площадке')
    expect(form.getByRole('button', { name: 'Завершить вход' })).toBeDisabled()
    server.on('POST /sources/oauth/complete', () => reply(400, 'Код устарел'))
    await user.type(form.getByLabelText('Адрес из строки браузера'), ' https://hr.test/?code=1&state=hra1.x ')
    await user.click(form.getByRole('button', { name: 'Завершить вход' }))
    expect(await form.findByRole('alert')).toHaveTextContent('Код устарел')
    server.on('POST /sources/oauth/complete', () => server.db.sources[0])
    await user.click(form.getByRole('button', { name: 'Завершить вход' }))
    await toast('«hh.ru» подключена')
    expect(server.sent('POST /sources/oauth/complete')).toEqual({ redirect_url: 'https://hr.test/?code=1&state=hra1.x' })
  })
  it('без ключа шифрования добавить нельзя; ошибка загрузки видна', async () => {
    server.db.sourceCatalog.keys_storable = false
    const { unmount } = await openApp('#/settings/sources')
    expect(await screen.findByText(/HRA_SECRET_KEY, поэтому ключи площадок сохранить нельзя/)).toBeVisible()
    expect(await button('Добавить площадку')).toBeDisabled()
    unmount()
    server.on('GET /sources', () => reply(500, 'Площадки недоступны'))
    await openApp('#/settings/sources')
    expect(await screen.findByRole('alert')).toHaveTextContent('Площадки недоступны')
  })
})

describe('возврат с площадки после входа', () => {
  const back = (query: string) => {
    window.history.replaceState(null, '', `/${query}`)
    sessionStorage.setItem('hra.sources.return', '#/v/v1')
    return openApp('#/')
  }
  it.each([
    ['подключилась', '?code=abc&state=hra1.x', () => server.db.sources[0], '«hh.ru» подключена'],
    ['вход не подтверждён', '?code=abc&state=hra1.x', () => source('s1', { status: 'error', status_error: '' }), '«hh.ru»: вход не подтверждён'],
    ['сервер отказал', '?code=abc&state=hra1.x', () => reply(400, 'Код уже использован'), 'Код уже использован'],
    ['нет кода', '?state=hra1.x&error=server_error', () => reply(500), 'Площадка не дала доступ: вход не завершён'],
  ])('%s; код не остаётся в адресе', async (_, query, handler, message) => {
    server.on('POST /sources/oauth/complete', handler)
    await back(query)
    await toast(message)
    expect(window.location.search).toBe('')
    await at('#/settings/sources')
  })
  it('чужой state не трогает', async () => {
    await back('?code=abc&state=other')
    await button(/^Учётная запись/)
    expect(server.calls('POST /sources/oauth/complete')).toHaveLength(0)
    window.history.replaceState(null, '', '/')
  })
})

describe('поиск на площадках', () => {
  const find = async (hash = '#/v/v1') => {
    const { user } = await openApp(hash)
    await choose(user, 'Действия с вакансией', 'Найти на площадках')
    return { user, dialog: await box('Найти кандидатов на площадках') }
  }
  it('ищет с фильтрами, листает и добавляет выбранных в вакансию', async () => {
    const { user, dialog } = await find()
    const text = await dialog.findByLabelText('Что ищем')
    expect(text).toHaveValue('Менеджер по продажам')
    expect(dialog.getByLabelText('Регион')).toHaveValue('113')
    await user.selectOptions(dialog.getByLabelText('Опыт'), 'от 3 до 6 лет')
    await user.type(dialog.getByLabelText('Зарплата от, ₽'), '90000')
    await user.type(dialog.getByLabelText('до, ₽'), '150000')
    await user.selectOptions(dialog.getByLabelText('Обновлено'), 'за неделю')
    await user.selectOptions(dialog.getByLabelText('Порядок'), 'сначала обновлённые')
    await user.click(dialog.getByRole('button', { name: 'Найти' }))
    const found = within(await dialog.findByRole('region', { name: 'Найденные резюме' }))
    expect(server.sent('POST /vacancies/:id/sources/:sid/search')).toEqual({ text: 'Менеджер по продажам', area: '113', experience: 'between3And6', salary_from: 90000, salary_to: 150000,
      period_days: 7, order_by: 'publication_time', page: 0, per_page: 20 })
    expect(found.getByText(/Казань · опыт 5 лет 2 мес\. · обновлено 15\.06\.2026/u)).toBeVisible()
    expect(found.getByText('опыт меньше месяца')).toBeVisible()
    expect(found.getByRole('link', { name: 'На hh.ru' })).toHaveAttribute('href', 'https://hh.ru/resume/h1')
    expect(found.getByRole('checkbox', { name: 'Выбрать: Старший менеджер' })).toBeDisabled()
    await user.click(found.getByRole('button', { name: 'Дальше' }))
    expect(await found.findByText('страница 2 из 3')).toBeVisible()

    const first = found.getByRole('checkbox', { name: 'Выбрать: Менеджер по продажам' })
    await user.click(first)
    await user.click(first)
    expect(dialog.getByRole('button', { name: 'Добавить в вакансию' })).toBeDisabled()
    await user.click(first)
    await user.click(dialog.getByRole('button', { name: 'Добавить в вакансию (1)' }))
    await toast('Добавлено 1 резюме: идёт анализ')
    expect(server.sent('POST /vacancies/:id/sources/:sid/import')).toEqual({ ids: ['h1'] })
    expect(first).toBeDisabled()
  })
  it('не добавленные остаются доступными, причина видна', async () => {
    const { user, dialog } = await find()
    await dialog.findByLabelText('Что ищем')
    await user.click(dialog.getByRole('button', { name: 'Найти' }))
    const pick = await dialog.findByRole('checkbox', { name: 'Выбрать: Менеджер по продажам' })
    server.on('POST /vacancies/:id/sources/:sid/import', () => ({ candidates: [], errors: [{ file_name: 'hh.ru: h1', error: 'лимит просмотров исчерпан' }] }))
    await user.click(pick)
    await user.click(dialog.getByRole('button', { name: 'Добавить в вакансию (1)' }))
    await toast('hh.ru: h1: лимит просмотров исчерпан')
    expect(pick).toBeEnabled()
    server.on('POST /vacancies/:id/sources/:sid/import', () => reply(502, 'Площадка не отвечает'))
    await user.click(pick)
    await user.click(dialog.getByRole('button', { name: 'Добавить в вакансию (1)' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Площадка не отвечает')
  })
  it('пустая выдача и ошибка поиска', async () => {
    const { user, dialog } = await find()
    await dialog.findByLabelText('Что ищем')
    server.db.found = { items: [], found: 0, page: 0, pages: 0 }
    await user.click(dialog.getByRole('button', { name: 'Найти' }))
    expect(await dialog.findByText(/Ничего не нашлось/)).toBeVisible()
    server.on('POST /vacancies/:id/sources/:sid/search', () => reply(429, 'Слишком много запросов'))
    await user.click(dialog.getByRole('button', { name: 'Найти' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Слишком много запросов')
  })
  it('площадка без входа: искать нельзя, объясняет что делать', async () => {
    must(server.db.sources[1]).enabled = true
    const { user, dialog } = await find()
    await user.selectOptions(await dialog.findByLabelText('Площадка'), 'SuperJob — не подключена')
    expect(dialog.getByRole('button', { name: 'Найти' })).toBeDisabled()
    expect(dialog.getByText(/Площадка «SuperJob» не подключена/u)).toBeVisible()
  })
  it('у вакансии нет требований — добавлять не с чем сравнивать', async () => {
    const { dialog } = await find('#/v/v2')
    expect(await dialog.findByText(/У вакансии нет требований/)).toBeVisible()
  })
  it('площадок нет: владельцу — ссылка в настройки', async () => {
    server.db.sources = []
    const { dialog } = await find()
    expect(await dialog.findByRole('link', { name: /Подключить hh\.ru или SuperJob/ })).toHaveAttribute('href', '#/settings/sources')
  })
  it('площадок нет: рекрутеру — кого попросить', async () => {
    server.db.sources = []
    server.db.owner.role = 'recruiter'
    const { dialog } = await find()
    expect(await dialog.findByText(/Попросите администратора подключить/)).toBeVisible()
  })
})

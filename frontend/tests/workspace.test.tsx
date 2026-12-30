import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { answer, at, button, choose, heading, openApp, press, toast } from './support/app'
import { candidate } from './support/data'
import { page } from './support/setup'
import { reply, server } from './support/server'
import { must } from './support/must'

const row = async (name: string | RegExp) => must((await screen.findByRole('button', { name })).closest('tr'))
const resume = (name = 'cv.pdf') => new File(['текст'], name, { type: 'application/pdf' })
const picker = () => must(document.querySelector<HTMLInputElement>('input[type=file][accept*=".zip"]'))

describe('«Сегодня»', () => {
  it('складывает числа по вакансиям и ведёт в разбор', async () => {
    const { user } = await openApp()
    expect(await screen.findByText('Ждут решения 3 кандидата')).toBeVisible()
    expect(screen.getByText('ошибок: 1')).toBeVisible()
    // Вакансия без дел в список не попадает.
    const attention = screen.getByRole('region', { name: /Что требует внимания/ })
    expect(within(attention).queryByText('Бухгалтер')).toBeNull()
    await press(user, 'Разобрать «Менеджер по продажам»')
    await at('#/v/v1/triage/c1')
  })
  it('строка и список открывают вакансию', async () => {
    const { user } = await openApp()
    await user.click(await screen.findByText('устарел 1'))
    await at('#/v/v1')
  })
  it('когда вакансий нет, предлагает создать первую', async () => {
    server.db.vacancies = []
    server.db.today = { vacancies: [], decided_by_me_24h: 0 }
    const { user } = await openApp()
    expect(await screen.findByText('Начните с вакансии')).toBeVisible()
    await press(user, 'Новая вакансия')
    await screen.findByRole('dialog', { name: 'Новая вакансия' })
  })
  it('всё разобрано — так и говорит; сбой сводки не ломает страницу', async () => {
    server.db.today = { vacancies: [{ ...must(server.db.today.vacancies[1]) }], decided_by_me_24h: 0 }
    await openApp()
    expect(await screen.findByText('Все проанализированные кандидаты разобраны')).toBeVisible()
    expect(screen.getByText('Новых резюме, ошибок и кандидатов без решения нет.')).toBeVisible()
  })
  it.each([[3, 'Доброй ночи'], [9, 'Доброе утро'], [15, 'Добрый день'], [21, 'Добрый вечер']])('в %i ч. здоровается: %s', async (hour, text) => {
    vi.spyOn(Date.prototype, 'getHours').mockReturnValue(hour)
    await openApp()
    await heading(`${text}, Анна`)
  })
})

describe('вакансии', () => {
  it('список: поиск, числа и переход', async () => {
    const { user } = await openApp('#/vacancies')
    const line = await row('Менеджер по продажам')
    expect(within(line).getByText('4 из 5')).toBeVisible()
    await user.type(screen.getByLabelText('Поиск вакансии'), 'бух')
    expect(await screen.findByText('Показано 1 из 2')).toBeVisible()
    await press(user, 'Бухгалтер')
    await at('#/v/v2')
  })
  it.each([['Кандидаты', '#/v/v1'], ['Обзор и требования', '#/v/v1/overview'], ['Разбор по одному', '#/v/v1/triage/c1'], ['Матрица', '#/v/v1/compare']])('меню строки: %s', async (item, hash) => {
    const { user } = await openApp('#/vacancies')
    await screen.findByText('3', { selector: '.badge' })
    await choose(user, 'Действия: Менеджер по продажам', item)
    await at(hash)
  })
  it('копия сразу открывается на правку требований', async () => {
    const { user } = await openApp('#/vacancies')
    await choose(user, 'Действия: Менеджер по продажам', 'Создать копию')
    await at('#/v/v8')
    await screen.findByRole('dialog', { name: /Вакансия и требования/ })
    await toast('Копия вакансии создана')
  })
  it('удаляется только после подтверждения', async () => {
    const { user } = await openApp('#/vacancies')
    await choose(user, 'Действия: Бухгалтер', 'Удалить…')
    await answer(user, 'Удалить вакансию «Бухгалтер»?', 'Отмена')
    expect(server.calls('DELETE /vacancies/:id')).toHaveLength(0)
    await choose(user, 'Действия: Бухгалтер', 'Удалить…')
    await answer(user, 'Удалить вакансию «Бухгалтер»?', 'Удалить вакансию')
    await toast('Вакансия удалена')
    expect(server.calls('DELETE /vacancies/v2')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Бухгалтер' })).toBeNull()
  })
  it('рекрутеру удаление не предлагают', async () => {
    server.db.owner.role = 'recruiter'
    const { user } = await openApp('#/vacancies')
    await press(user, 'Действия: Бухгалтер')
    await screen.findByRole('menuitem', { name: 'Создать копию' })
    expect(screen.queryByRole('menuitem', { name: 'Удалить…' })).toBeNull()
  })
  it('пустой список зовёт создать вакансию', async () => {
    server.db.vacancies = []
    await openApp('#/vacancies')
    expect(await heading('Пока нет вакансий')).toBeVisible()
  })
})

describe('страница вакансии', () => {
  it('загружает резюме и говорит, какие не подошли', async () => {
    server.on('POST /vacancies/:id/candidates', () => ({ candidates: [candidate('n1', 'Новый Человек')], errors: [{ file_name: 'b.exe', error: 'такой файл не поддерживается' }] }))
    await openApp('#/v/v1')
    await heading(/^Менеджер по продажам/)
    fireEvent.change(picker(), { target: { files: [resume('a.pdf'), resume('b.exe')] } })
    await toast(/Не загружены: b\.exe \(такой файл не поддерживается\)/)
    await toast('Загружено резюме: 1. Анализ начался.')
    fireEvent.change(picker(), { target: { files: [] } })
    expect(server.calls('POST /vacancies/v1/candidates')).toHaveLength(1)
  })
  it('пока идёт анализ, список обновляется сам', async () => {
    must(server.db.candidates[3]).status = 'processing'
    await openApp('#/v/v1')
    expect(await screen.findByText(/· идёт анализ/u)).toBeVisible()
    Object.assign(must(server.db.candidates[3]), candidate('c4', 'Нина Белова', { score: 88 }))
    await waitFor(() => expect(screen.queryByText(/· идёт анализ/u)).toBeNull(), { timeout: 4000 })
    expect(within(await row('Нина Белова')).getByText('88')).toBeVisible()
  })
  it('устаревшие оценки пересчитываются', async () => {
    const { user } = await openApp('#/v/v1')
    expect(await screen.findByText(/У 1 кандидатов анализ сделан по старым требованиям/)).toBeVisible()
    await press(user, 'Пересчитать')
    await toast('Пересчёт запущен')
    await waitFor(() => expect(screen.queryByText(/по старым требованиям/)).toBeNull())
  })
  it('меню «…»: правка требований, копия, удаление', async () => {
    const { user } = await openApp('#/v/v1')
    await choose(user, 'Действия с вакансией', 'Изменить требования')
    const box = await screen.findByRole('dialog', { name: /Вакансия и требования/ })
    const title = within(box).getByLabelText('Название')
    await user.clear(title)
    expect(within(box).getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    await user.type(title, 'Старший менеджер')
    await user.click(within(box).getByRole('button', { name: 'Сохранить' }))
    await toast('Требования сохранены')
    await heading(/^Старший менеджер/)
    expect(server.sent('PATCH /vacancies/v1')).toMatchObject({ title: 'Старший менеджер', requirements: [{ text: 'Опыт работы от 3 лет: продажи', weight: 2 }, {}, {}, {}] })

    await choose(user, 'Действия с вакансией', 'Удалить вакансию…')
    await answer(user, 'Удалить вакансию «Старший менеджер»?', 'Удалить вакансию')
    await at('#/vacancies')
  })
  it('ошибка сохранения требований остаётся в окне', async () => {
    server.on('PATCH /vacancies/:id', () => reply(409, 'Вакансию изменил другой сотрудник'))
    const { user } = await openApp('#/v/v1/overview')
    await press(user, 'Изменить')
    const box = await screen.findByRole('dialog', { name: /Вакансия и требования/ })
    await user.click(within(box).getByRole('button', { name: 'Сохранить' }))
    expect(await within(box).findByRole('alert')).toHaveTextContent('Вакансию изменил другой сотрудник')
    await user.click(within(box).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('вакансии нет — показывает ошибку, а не пустоту', async () => {
    await openApp('#/v/nope')
    await toast('Не найдено')
  })
})

describe('обзор вакансии', () => {
  it('показывает итоги, очередь, покрытие и веса требований', async () => {
    const { user } = await openApp('#/v/v1/overview')
    expect(await screen.findByText('рекомендованы ИИ')).toBeVisible()
    expect(await heading('Обработка · 1')).toBeVisible()
    expect(screen.getByLabelText('Этап: ошибка')).toBeVisible()
    expect(await screen.findByText('подтверждено у 2 из 4')).toBeVisible()
    expect(screen.getByText(/· важное ×2/u)).toBeVisible()
    expect(screen.getByText(/· ключевое ×3/u)).toBeVisible()
    await press(user, 'Нина Белова')
    await at('#/v/v1/c/c4')
  })
  it('сводку ИИ составляет по кнопке', async () => {
    const { user } = await openApp('#/v/v1/overview')
    await press(user, 'Составить сводку')
    expect(await screen.findByText('Двое подходят уверенно.')).toBeVisible()
    expect(screen.getByText('Мало кто знает CRM')).toBeVisible()
    // Лидера, которого уже удалили, называет так, как его назвала сводка.
    expect(screen.getByRole('button', { name: 'Кандидат 9' })).toBeVisible()
    server.on('POST /vacancies/:id/summary', () => reply(402, 'Бюджет исчерпан'))
    await press(user, 'Обновить')
    expect(await screen.findByRole('alert')).toHaveTextContent('Бюджет исчерпан')
    const leaders = screen.getByRole('region', { name: /Сводка ИИ по кандидатам/ })
    await user.click(within(leaders).getByRole('button', { name: 'Иван Петров' }))
    await at('#/v/v1/c/c1')
  })
  it('редкое обязательное требование отмечено отдельно', async () => {
    for (const id of ['c1', 'c2', 'c5']) {
      const checks = must(must(server.db.candidates.find((c) => c.id === id)).analysis).result.requirements
      must(checks[1]).status = id === 'c1' ? 'claimed' : 'unknown'
    }
    await openApp('#/v/v1/overview')
    expect(await screen.findByText(/Реже всего подтверждается обязательное требование «Английский/u)).toHaveTextContent(/Ещё у 2 кандидатов[\s\S]*У 1 навык только заявлен/)
  })
  it.each([['queued', 2, 'в очереди, 2-й'], ['queued', null, 'в очереди'], ['running', null, 'анализ идёт'], ['retry', null, 'ждёт повтора']] as const)('этап %s (%s): %s', async (stage, position, label) => {
    Object.assign(must(server.db.queue[0]), { stage, position })
    await openApp('#/v/v1/overview')
    expect(await screen.findByLabelText(`Этап: ${label}`)).toBeVisible()
  })
  it('без кандидатов и требований объясняет, с чего начать', async () => {
    server.db.candidates = []
    await openApp('#/v/v2/overview')
    await heading('Кандидатов пока нет')
    expect(screen.getAllByText('Нет')).toHaveLength(2)
  })
})

describe('каркас программы', () => {
  it('левое меню ведёт по разделам и помнит последнюю вакансию', async () => {
    const { user } = await openApp()
    const rail = await screen.findByRole('navigation', { name: 'Разделы' })
    expect(within(rail).getByRole('button', { name: /Матрица/ })).toBeDisabled()
    await user.click(within(rail).getByRole('button', { name: /Вакансии/ }))
    await at('#/vacancies')
    await press(user, 'Менеджер по продажам')
    await user.click(within(rail).getByRole('button', { name: /Матрица/ }))
    await at('#/v/v1/compare')
    await user.click(within(rail).getByRole('button', { name: /Отчёты/ }))
    await at('#/reports')
    await user.click(within(rail).getByRole('button', { name: /Сегодня/ }))
    await waitFor(() => expect(window.location.hash).toMatch(/^(#\/)?$/))
  })
  it('свёрнутое меню запоминается на сервере', async () => {
    const { user } = await openApp()
    await press(user, 'Свернуть левое меню')
    await button('Развернуть левое меню')
    await waitFor(() => expect(server.sent('PUT /me/prefs')).toMatchObject({ ui: { rail_collapsed: true } }))
  })
  it('меню учётной записи: настройки и выход', async () => {
    const { user } = await openApp()
    await choose(user, /^Учётная запись: Анна/, 'Настройки')
    await screen.findByRole('dialog', { name: 'Настройки' })
    await press(user, 'Закрыть настройки')
    await choose(user, /^Учётная запись: Анна/, 'Выйти')
    await heading('Вход')
    expect(server.calls('POST /auth/logout')).toHaveLength(1)
  })
  it('хлебные крошки возвращают назад', async () => {
    const { user } = await openApp('#/v/v1/c/c1')
    const crumbs = await screen.findByRole('navigation', { name: 'Вы здесь' })
    await within(crumbs).findByText('Иван Петров')
    await user.click(within(crumbs).getByRole('button', { name: 'Менеджер по продажам' }))
    await at('#/v/v1')
  })
  it.each([['#/today', /Анна/], ['#/candidates', 'Кандидаты'], ['#/vacancies', 'Вакансии'], ['#/reports', 'Отчёты']])('%s: название раздела одно, строки над ним нет', async (hash, title) => {
    await openApp(hash)
    await heading(title)
    expect(screen.queryByRole('navigation', { name: 'Вы здесь' })).toBeNull()
  })
})

describe('уведомления', () => {
  it.each(['#/today', '#/candidates', '#/v/v1', '#/v/v1/c/c1'])('%s: колокольчик в заголовке окна', async (hash) => {
    await openApp(hash)
    expect((await button(/^Уведомления: /)).closest('.titlebar')).not.toBeNull()
  })
  it('собраны из данных; просмотренные больше не горят', async () => {
    Object.assign(server.db.budget, { warn: true, percent: 85, used_24h: 100 })
    const { user } = await openApp()
    const bell = await button('Уведомления: 6')
    await waitFor(() => expect(bell.querySelector('.badge-dot')).not.toBeNull())
    await user.click(bell)
    expect(await screen.findByRole('menuitem', { name: /Потрачено 85% бюджета на ИИ/ })).toBeVisible()
    expect(screen.getByRole('menuitem', { name: /Ваш лимит анализов на сутки исчерпан/ })).toBeVisible()
    await waitFor(() => expect(bell.querySelector('.badge-dot')).toBeNull())
    await waitFor(() => expect(server.sent('PUT /me/prefs')).toMatchObject({ ui: { seen_notes: { ev1: 1, wv1: 3, budget: 1 } } }))
    await user.click(screen.getByRole('menuitem', { name: /Ошибки анализа: 1/ }))
    await at('#/v/v1/overview')
  })
  it('исчерпанный бюджет важнее предупреждения; решённое забывается', async () => {
    server.db.prefs.ui.seen_notes = { old: 5, wv1: 9 }
    Object.assign(server.db.budget, { warn: true, exceeded: true })
    const { user } = await openApp()
    await press(user, /^Уведомления: 5/)
    expect(await screen.findByRole('menuitem', { name: /Бюджет на ИИ исчерпан/ })).toBeVisible()
    await waitFor(() => expect(server.sent('PUT /me/prefs')).toMatchObject({ ui: { seen_notes: { wv1: 3 } } }))
    expect(JSON.stringify(server.sent('PUT /me/prefs'))).not.toContain('"old"')
  })
  it('нечего показывать — так и написано', async () => {
    server.db.today.vacancies = []
    const { user } = await openApp()
    await press(user, 'Уведомлений нет')
    expect(await screen.findByText('Ничего не требует внимания.')).toBeVisible()
  })
})

describe('поиск и команды (Ctrl+K)', () => {
  const open = async () => {
    const app = await openApp()
    await heading(/Анна/)
    await act(() => Promise.resolve()) // обработчик сочетания ставится сразу после отрисовки
    // Код клавиши, а не буква: в русской раскладке это «л».
    fireEvent.keyDown(window, { code: 'KeyK', key: 'л', ctrlKey: true })
    return { ...app, input: await screen.findByRole('combobox', { name: 'Что найти' }) }
  }
  it('находит кандидата по имени и открывает его', async () => {
    const { user, input } = await open()
    await user.type(input, 'дубов')
    const hit = await screen.findByRole('option', { name: /Олег Дубов/ })
    expect(hit).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Enter}')
    await at('#/v/v1/c/c3')
    expect(screen.queryByRole('combobox', { name: 'Что найти' })).toBeNull()
  })
  it('стрелки ходят по списку, Esc закрывает', async () => {
    const { user } = await open()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}')
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Сегодня')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('combobox', { name: 'Что найти' })).toBeNull()
  })
  it('ничего не нашлось; щелчок мимо закрывает', async () => {
    const { user, input } = await open()
    await user.type(input, 'йцукен')
    expect(await screen.findByText('Ничего не найдено.')).toBeVisible()
    await user.keyboard('{Enter}')
    fireEvent.mouseDown(must(document.querySelector('.cmdk-layer')))
    expect(screen.queryByRole('combobox', { name: 'Что найти' })).toBeNull()
  })
  it.each([['Все вакансии', '#/vacancies'], ['Все кандидаты', '#/candidates'], ['Отчёты', '#/reports'], ['Внешний вид', '#/settings/appearance'], ['Помощь', '#/settings/help'],
    ['ИИ: провайдеры', '#/settings/ai'], ['ИИ: бюджеты', '#/settings/ai-limits'], ['Пользователи', '#/settings/users'], ['Бухгалтер', '#/v/v2']])('команда «%s»', async (name, hash) => {
    const { user } = await open()
    await user.click(await screen.findByRole('option', { name: new RegExp(`^${name}`) }))
    await at(hash)
  })
  it('смена пароля открывается командой и отменяется', async () => {
    const { user } = await open()
    await user.click(await screen.findByRole('option', { name: 'Сменить пароль' }))
    await heading('Смена пароля')
    await press(user, 'Отмена')
    expect(await heading(/Анна/)).toBeVisible()
  })
  it('на своём компьютере сотрудников нет, рекрутеру настройки ИИ не предлагают', async () => {
    Object.assign(server.db.owner, { role: 'recruiter', local_mode: true })
    await open()
    expect(screen.queryByRole('option', { name: /^Пользователи/ })).toBeNull()
    expect(screen.queryByRole('option', { name: /^ИИ/ })).toBeNull()
    expect(screen.queryByRole('option', { name: 'Сменить пароль' })).toBeNull()
  })
})

describe('предупреждения об ИИ над рабочими экранами', () => {
  it('модель не подключена: владельцу — кнопка, рекрутеру — к кому идти', async () => {
    server.db.aiStatus.roles = {}
    const { user, unmount } = await openApp('#/v/v1')
    expect(await screen.findByText('ИИ не подключён.')).toBeVisible()
    await press(user, 'Подключить ИИ')
    await at('#/settings/ai')
    unmount()
    server.db.owner.role = 'recruiter'
    await openApp('#/v/v1')
    expect(await screen.findByText(/Попросите владельца подключить ИИ/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Подключить ИИ' })).toBeNull()
  })
  it('бюджет на исходе — с суммами и переходом к лимитам', async () => {
    Object.assign(server.db.budget, { warn: true, percent: 85, spent: 4250 })
    const { user } = await openApp('#/v/v1')
    expect(await screen.findByText(/Потрачено 85% месячного бюджета на ИИ: 4\s250 ₽ из 5\s000 ₽/u)).toBeVisible()
    await press(user, 'Бюджеты и лимиты')
    await at('#/settings/ai-limits')
  })
  it('бюджет и суточный лимит исчерпаны', async () => {
    Object.assign(server.db.budget, { warn: true, exceeded: true, percent: 104, used_24h: 100 })
    await openApp('#/v/v1')
    expect(await screen.findByText(/Месячный бюджет на ИИ исчерпан/)).toBeVisible()
    expect(screen.getByText(/Ваш лимит на сутки исчерпан: 100 из 100/)).toBeVisible()
  })
})

it('возврат с hh.ru завершает вход и убирает код из адреса', async () => {
  window.history.replaceState(null, '', '/?code=abc&state=hra1.xyz')
  sessionStorage.setItem('hra.sources.return', '#/settings/sources')
  await openApp('')
  await toast('«hh.ru» подключена')
  expect(server.sent('POST /sources/oauth/complete')).toEqual({ code: 'abc', state: 'hra1.xyz' })
  expect(window.location.search).toBe('')
  expect(page.assigned).toEqual([])
})
it('отменённый вход на hh.ru объясняется', async () => {
  window.history.replaceState(null, '', '/?error=access_denied&state=hra1.xyz')
  await openApp('')
  await toast('Вход на площадке отменён')
  expect(server.calls('POST /sources/oauth/complete')).toHaveLength(0)
})

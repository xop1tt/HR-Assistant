import { describe, expect, it } from 'vitest'
import { missing } from '../src/access'
import { marks, queryStems, search, snippet, stem, type Doc } from '../src/helpSearch'
import { applyFilters, DEFAULT_FILTERS, groupOf, isFiltered } from '../src/listing'
import { formatRoute, parseRoute, type Route } from '../src/router'
import { candName, NO_NAME, plural, recReason } from '../src/ui'
import { candidate, owner } from './support/data'

describe('адреса страниц', () => {
  const routes: [string, Route][] = [
    ['#/', { page: 'today' }],
    ['#/vacancies', { page: 'vacancies' }],
    ['#/candidates', { page: 'candidates' }],
    ['#/reports', { page: 'reports' }],
    ['#/settings', { page: 'settings' }],
    ['#/settings/ai', { page: 'settings', section: 'ai' }],
    ['#/settings/appearance/theme', { page: 'settings', section: 'appearance', focus: 'theme' }],
    ['#/v/v1', { page: 'vacancies', vacancyId: 'v1' }],
    ['#/v/v1/overview', { page: 'vacancies', vacancyId: 'v1', tab: 'overview' }],
    ['#/v/v1/c/c1', { page: 'vacancies', vacancyId: 'v1', candidateId: 'c1' }],
    ['#/v/v1/triage', { page: 'triage', vacancyId: 'v1' }],
    ['#/v/v1/triage/c1', { page: 'triage', vacancyId: 'v1', candidateId: 'c1' }],
    ['#/v/v1/compare', { page: 'compare', vacancyId: 'v1' }],
    ['#/v/v1/compare/c1,c2', { page: 'compare', vacancyId: 'v1', ids: ['c1', 'c2'] }],
  ]
  it.each(routes)('%s читается и собирается обратно', (hash, route) => {
    expect(parseRoute(hash)).toEqual(route)
    expect(formatRoute(route)).toBe(hash)
  })
  it.each<[string, Route]>([
    ['', { page: 'today' }],
    ['#/today', { page: 'today' }],
    ['#/nowhere', { page: 'today' }],
    // Старые адреса из закладок.
    ['#/users', { page: 'settings', section: 'users' }],
    ['#/ai', { page: 'settings', section: 'ai' }],
    ['#/settings/system', { page: 'settings', section: 'updates' }],
    ['#/settings/about', { page: 'settings', section: 'updates' }],
    ['#/settings/nope', { page: 'settings' }],
    // Подозрительные идентификаторы в адрес запроса не попадают.
    ['#/v/..%2f..', { page: 'today' }],
    ['#/v/v1/c/<script>', { page: 'vacancies', vacancyId: 'v1' }],
    ['#/v/v1/triage/a b', { page: 'triage', vacancyId: 'v1' }],
    ['#/v/v1/compare/c1', { page: 'compare', vacancyId: 'v1' }],
    ['#/v/v1/compare/a,b,c,d,e,f,g', { page: 'compare', vacancyId: 'v1', ids: ['a', 'b', 'c', 'd', 'e'] }],
  ])('%s ведёт на безопасную страницу', (hash, route) => {
    expect(parseRoute(hash)).toEqual(route)
  })
})

describe('кому доступны разделы настроек', () => {
  const boss = owner()
  const recruiter = { ...boss, role: 'recruiter' as const }
  it.each([
    [boss, 'users', undefined], [recruiter, 'users', 'owner'], [{ ...boss, local_mode: true }, 'users', 'server'],
    [boss, 'transfer', 'local'], [{ ...boss, local_mode: true }, 'transfer', undefined], [recruiter, 'ai', 'owner'],
    [boss, 'app', 'desktop'], [recruiter, 'appearance', undefined],
  ] as const)('$1', (user, section, need) => {
    expect(missing(user, section)).toBe(need)
  })
  it('учитывает условия самой настройки', () => {
    expect(missing(boss, 'account', ['local'])).toBe('local')
  })
})

describe('список кандидатов', () => {
  const ivan = candidate('c1', 'Иван Петров', { score: 91, created_at: '2026-06-01T00:00:00Z' })
  const anna = candidate('c2', 'Анна Белова', { score: 91, created_at: '2026-06-03T00:00:00Z', decision: 'invite' })
  const wait = candidate('c3', 'Яна Орлова', { score: null, recommendation: null, status: 'processing', created_at: '2026-06-02T00:00:00Z' })
  const all = [wait, ivan, anna]
  const names = (f: Partial<typeof DEFAULT_FILTERS>) => applyFilters(all, { ...DEFAULT_FILTERS, ...f }).map((c) => c.id)

  it('сортирует по баллу, при равенстве — по имени, без балла — в конце', () => expect(names({})).toEqual(['c2', 'c1', 'c3']))
  it('сортирует по имени и по дате', () => {
    expect(names({ sort: 'name' })).toEqual(['c2', 'c1', 'c3'])
    expect(names({ sort: 'date' })).toEqual(['c2', 'c3', 'c1'])
  })
  it('ищет по имени и по файлу без учёта регистра', () => {
    expect(names({ q: ' ПЕТРОВ ' })).toEqual(['c1'])
    expect(names({ q: 'c3.pdf' })).toEqual(['c3'])
  })
  it('отбирает по решению', () => {
    expect(names({ decision: 'none' })).toEqual(['c1', 'c3'])
    expect(names({ decision: 'invite' })).toEqual(['c2'])
  })
  it('пробелы в поиске — ещё не фильтр', () => {
    expect(isFiltered({ ...DEFAULT_FILTERS, q: '  ' })).toBe(false)
    expect(isFiltered({ ...DEFAULT_FILTERS, decision: 'none' })).toBe(true)
  })
  it('раскладывает по группам', () => {
    expect([ivan, wait, { ...ivan, status: 'error' as const }].map(groupOf)).toEqual(['good', 'pending', 'error'])
  })
})

describe('подписи', () => {
  it.each([[1, 'кандидат'], [3, 'кандидата'], [5, 'кандидатов'], [11, 'кандидатов'], [12, 'кандидатов'], [21, 'кандидат'], [104, 'кандидата'], [0, 'кандидатов']])('%i %s', (n, word) => {
    expect(plural(n, 'кандидат', 'кандидата', 'кандидатов')).toBe(word)
  })
  it.each([
    ['Иван Петров', 'cv.pdf', 'Иван Петров'],
    ['Иванов Иван', 'Иванов Иван.pdf', 'Иванов Иван'],
    ['резюме_итог', 'резюме_итог.docx', NO_NAME],
    ['', 'cv.pdf', NO_NAME],
  ])('имя «%s» из файла %s показывается как «%s»', (display_name, file_name, shown) => {
    expect(candName({ display_name, file_name })).toBe(shown)
  })
  it('объясняет рекомендацию', () => {
    expect(recReason('bad', 88, ['Опыт'])).toContain('«Опыт»')
    expect(recReason('bad', 40, [])).toContain('ниже 50')
    expect(recReason('mid', 60, [])).toContain('от 50 до 74')
    expect(recReason('good', 80, [])).toContain('от 75')
  })
})

describe('поиск в «Помощи»', () => {
  const docs: Doc[] = [
    { id: 'budget', title: 'Как ограничить расходы', words: 'бюджет лимит деньги', text: 'Задайте месячный бюджет. Ещё есть лимит на человека.' },
    { id: 'password', title: 'Как сменить пароль', words: 'пароль вход', text: 'Откройте учётную запись и нажмите «Сменить пароль».' },
    { id: 'export', title: 'Export to Excel', words: 'xlsx table', text: 'Download the matrix as an Excel file.' },
  ]
  it.each([
    ['лимита', 'budget'], ['Бюджеты', 'budget'], ['ещё', 'budget'], ['как сменить пароль', 'password'],
    ['gfhjkm', 'password'], ['паролт', 'password'], ['tables', 'export'], ['учучёт', undefined],
  ])('«%s» → %s', (q, id) => { expect(search(docs, q).ids[0]).toBe(id) })
  it('по пустому запросу и одним знакам ничего не находит', () => {
    expect(search(docs, '').ids).toEqual([])
    expect(search(docs, '!!!').ids).toEqual([])
  })
  it('служебные слова отбрасывает, но не когда кроме них ничего нет', () => {
    expect(queryStems('как сменить')).toEqual([stem('сменить')])
    expect(queryStems('что где')).toEqual(['что', 'где'])
  })
  it('не режет короткие слова', () => {
    expect(stem('ИИ'.toLowerCase())).toBe('ии')
    expect(stem('стоит').length).toBeGreaterThanOrEqual(4)
  })
  it('отмечает совпавшие слова', () => {
    expect(marks('Задайте бюджет', ['бюджет'])).toEqual([{ text: 'Задайте', hit: false }, { text: ' ', hit: false }, { text: 'бюджет', hit: true }])
    expect(marks('Текст', [])).toEqual([{ text: 'Текст', hit: false }])
  })
  it('вырезает кусок текста вокруг совпадения', () => {
    const long = `${'начало '.repeat(40)}бюджет ${'конец '.repeat(40)}`
    const cut = snippet(long, ['бюджет'])
    expect(cut).toContain('бюджет')
    expect(cut.startsWith('…') && cut.endsWith('…')).toBe(true)
    expect(cut.length).toBeLessThan(200)
    expect(snippet('Коротко', ['нет'])).toBe('Коротко')
  })
})

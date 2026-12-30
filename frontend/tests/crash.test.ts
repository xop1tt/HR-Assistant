import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Crash from '../src/crash'
import { startDesktop, stopDesktop } from './support/desktop'

const report = { kind: 'ui', version: '0.6.4', os: 'Windows NT 10.0 Chrome/140', type: 'TypeError', frames: ['assets/index.js:1:2'] }
let crash: typeof Crash
beforeEach(async () => { stopDesktop(); crash = await import('../src/crash') })

const failure = (message: string, stack: string, Type: ErrorConstructor = TypeError) => Object.assign(new Type(message), { stack })
const OURS = 'at x (http://localhost/assets/index-ab.js:10:20)\nat y (http://localhost/src/App.tsx?t=1:5:6)'

describe('что попадает в отчёт о сбое', () => {
  it('места в нашем коде и безопасное сообщение', () => {
    expect(crash.reportOf(failure('x is not a function', OURS))).toMatchObject({ kind: 'ui', type: 'TypeError: x is not a function', frames: ['assets/index-ab.js:10:20', 'src/App.tsx:5:6'] })
  })
  it('имя кандидата из текста ошибки не попадает', () => {
    const r = crash.reportOf(failure("Cannot read properties of undefined (reading 'Иван Петров')", OURS))
    expect(r?.type).toBe('TypeError: Cannot read properties of undefined')
    expect(crash.reportOf(failure('Неверные данные: Иван Петров', OURS, Error))?.type).toBe('Error')
    expect(JSON.stringify(r)).not.toContain('Петров')
  })
  it('чужие ошибки, обрывы связи и не-ошибки пропускаются', () => {
    expect(crash.reportOf(failure('x', 'at chrome-extension://abc/content.js:1:1'))).toBeNull()
    expect(crash.reportOf(failure('Failed to fetch', OURS))).toBeNull()
    expect(crash.reportOf('строка')).toBeNull()
    expect(crash.reportOf(Object.assign(failure('x', OURS), { name: 'ApiError' }))).toBeNull()
  })
  it('лишнее в готовом отчёте отбрасывается', () => {
    crash.addCrash({ ...report, kind: 'неизвестный', os: 'имя: Иван', frames: ['app.main:1', 'C:\\Users\\Иван', 5] })
    expect(crash.crashQueue()).toEqual([{ ...report, kind: 'ui', os: '', frames: ['app.main:1'] }])
    crash.dropCrash()
    crash.addCrash(null)
    crash.addCrash({ frames: 'нет' })
    expect(crash.crashQueue()).toEqual([])
  })
})

describe('очередь отчётов', () => {
  it('один и тот же сбой спрашивается один раз, а за сеанс — не больше трёх', () => {
    const heard = vi.fn()
    const off = crash.onCrash(heard)
    crash.addCrash(report)
    crash.addCrash(report)
    for (const n of [1, 2, 3]) crash.addCrash({ ...report, type: `Error${n}` })
    expect(crash.crashQueue()).toHaveLength(3)
    expect(heard).toHaveBeenCalledTimes(3)
    off()
    crash.dropAll()
    expect(heard).toHaveBeenCalledTimes(3)
    expect(crash.crashQueue()).toEqual([])
  })
  it('ловит ошибки страницы и необработанные отказы', () => {
    crash.watchCrashes()
    window.dispatchEvent(new ErrorEvent('error', { error: failure('a is not defined', OURS, ReferenceError) }))
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: failure('b is not iterable', OURS) }))
    expect(crash.crashQueue().map((r) => r.type)).toEqual(['ReferenceError: a is not defined', 'TypeError: b is not iterable'])
  })
})

describe('текст и ссылка', () => {
  it('в заголовке — место в нашем коде: у сервера последнее, у интерфейса первое', () => {
    const frames = ['app.main:1', 'fastapi.routing:5', 'app.api.auth:7', 'starlette:2']
    expect(crash.crashTitle({ ...report, kind: 'api', type: 'KeyError', frames })).toBe('Сбой: KeyError в app.api.auth:7')
    expect(crash.crashTitle({ ...report, frames })).toBe('Сбой: TypeError в app.main:1')
    expect(crash.crashTitle({ ...report, frames: [] })).toBe('Сбой: TypeError')
  })
  it('пустые версия и система названы прямо', () => {
    expect(crash.crashText({ ...report, version: '', os: '' })).toMatch(/Версия: не определена[\s\S]*Система: не определена/)
  })
  it('длинный отчёт укорачивается до адреса, который примет GitHub', () => {
    const frames = Array.from({ length: 60 }, (_, i) => `app.${'module'.repeat(20)}:${i}`)
    const url = crash.crashIssueUrl({ ...report, frames })
    expect(url.length).toBeLessThanOrEqual(7000)
    expect(new URL(url).searchParams.get('template')).toBe('crash.yml')
    expect(new URL(url).searchParams.get('report')).toContain(frames[0])
  })
})

describe('сбои, которые сохранила программа', () => {
  it('забираются один раз, а после ответа человека программа их забывает', async () => {
    const program = startDesktop({ crashes: [{ ...report, kind: 'start' }] })
    crash = await import('../src/crash')
    await crash.loadSaved()
    await crash.loadSaved()
    expect(program.names()).toEqual(['crashes'])
    expect(crash.crashQueue()).toHaveLength(1)
    crash.dropCrash()
    await vi.waitFor(() => expect(program.names()).toEqual(['crashes', 'crashes-clear']))
  })
  it('старая версия программы их не отдаёт', async () => {
    const program = startDesktop({ crashes: [report] })
    program.errors.crashes = 'Неизвестная команда'
    crash = await import('../src/crash')
    await crash.loadSaved()
    expect(crash.crashQueue()).toEqual([])
  })
  it('в браузере программу не спрашивают', async () => {
    await crash.loadSaved()
    expect(crash.crashQueue()).toEqual([])
  })
})

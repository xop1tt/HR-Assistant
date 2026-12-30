import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { server } from './server'
import { noop } from '../../src/noop'

// Чего нет в jsdom, но есть в браузере. Подмены минимальные: тесты проверяют поведение программы, а не вёрстку.
configure({ asyncUtilTimeout: 4000 })

// findBy, waitFor и действия пользователя возвращаются, как только экран нарисован. Эффекты этого экрана (подписки,
// обработчики клавиш) React выполняет чуть позже, через setImmediate, и на загруженной машине тест его обгонял:
// событие уходило до подписки. Поэтому ждём очередь React: сначала эффекты, потом отрисовку, которую они вызвали.
// Берём настоящий setImmediate сейчас: в тестах с подменой времени он бы остановился.
const nextTask = (globalThis as unknown as { setImmediate: (f: () => void) => void }).setImmediate
const reactStep = () => new Promise<void>((done) => { nextTask(done) })
configure(({ asyncWrapper }) => ({
  asyncWrapper: (work) => asyncWrapper(async () => {
    const result = await work()
    await reactStep()
    await reactStep()
    return result
  }),
}))

/** Переходы и перезагрузки страницы: jsdom их не выполняет, поэтому записываем. */
export const page = {
  assigned: [] as string[], reloads: 0, onAssign: noop as (url: string) => void,
  /** Другой адрес страницы: например, сервер по http внутри сети. */
  address: {} as { protocol?: string; hostname?: string },
}

const realLocation = window.location
// Пустая цель: у настоящего location методы неизменяемы, и прокси поверх него не дал бы их подменить.
const locationProxy = new Proxy({} as Location, {
  get(_, key) {
    if (key === 'assign') return (url: string) => { page.assigned.push(url); page.onAssign(url) }
    if (key === 'reload') return () => { page.reloads++ }
    if (typeof key === 'string' && key in page.address) return page.address[key as keyof typeof page.address]
    const value: unknown = Reflect.get(realLocation, key, realLocation)
    return typeof value === 'function' ? value.bind(realLocation) : value
  },
  set: (_, key, value) => Reflect.set(realLocation, key, value, realLocation),
})
Object.defineProperty(globalThis, 'location', { configurable: true, value: locationProxy })

/** Ответы на media-запросы: по ним программа узнаёт тему системы и просьбу убрать анимации. */
export const media = {
  matches: new Set<string>(),
  listeners: new Map<string, Set<() => void>>(),
  set(query: string, on: boolean) {
    if (on) this.matches.add(query)
    else this.matches.delete(query)
    this.listeners.get(query)?.forEach((f) => f())
  },
}
Object.defineProperty(globalThis, 'matchMedia', {
  configurable: true, writable: true,
  value: (query: string) => ({
    get matches() { return media.matches.has(query) },
    media: query,
    addEventListener: (_: string, f: () => void) => {
      const all = media.listeners.get(query) ?? new Set()
      all.add(f)
      media.listeners.set(query, all)
    },
    removeEventListener: (_: string, f: () => void) => { media.listeners.get(query)?.delete(f) },
  }),
})

Element.prototype.scrollIntoView = noop
Element.prototype.scrollTo = noop
Element.prototype.animate = () => ({ cancel: noop }) as unknown as Animation
// В jsdom нет раскладки: offsetParent всегда null, и окна считали бы все свои кнопки скрытыми.
Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get(this: HTMLElement) { return this.parentElement } })
globalThis.print = noop
if (!globalThis.CSS?.escape) Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (s: string) => s.replace(/[^\w-]/g, '\\$&') } })

beforeEach(() => {
  server.reset()
  vi.stubGlobal('fetch', server.fetch)
})

afterEach(async () => {
  cleanup()
  await reactStep() // остаток работы React не должен выполняться после конца файла, когда window уже нет
  vi.useRealTimers()
  const unexpected = [...server.unexpected]
  page.assigned.length = 0
  page.reloads = 0
  page.onAssign = noop
  page.address = {}
  media.matches.clear()
  localStorage.clear()
  sessionStorage.clear()
  for (const c of document.cookie.split('; ')) document.cookie = `${c.split('=')[0]}=; path=/; max-age=0`
  realLocation.hash = ''
  expect(unexpected, 'запросы, которых нет в tests/support/server.ts').toEqual([])
})

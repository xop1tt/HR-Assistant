import { vi } from 'vitest'

// Вместо @tauri-apps/api: страницы самой программы (desktop/ui) отдают команды сюда, а состояние приходит от теста.

export interface Call { cmd: string; args: Record<string, unknown> }

const program = {
  calls: [] as Call[],
  /** Ответ программы на команду. Ошибка — текст для пользователя, как у команд Tauri. */
  answer: (_cmd: string, _args: Record<string, unknown>): unknown => undefined,
  events: new Map<string, (e: { payload: unknown }) => void>(),
  emit(event: string, payload: unknown) { this.events.get(event)?.({ payload }) },
}
// Каждая страница открывается со свежим кодом (vi.resetModules), и этот файл тоже загружается заново: состояние у всех копий одно.
const shared = globalThis as { tauriProgram?: typeof program }
export const tauri = shared.tauriProgram ??= program

export async function invoke(cmd: string, args: Record<string, unknown>) {
  tauri.calls.push({ cmd, args })
  return await tauri.answer(cmd, args)
}

export function listen(event: string, f: (e: { payload: unknown }) => void) {
  tauri.events.set(event, f)
  return Promise.resolve(() => tauri.events.delete(event))
}

// Файлы берутся по шаблону, а не импортом: при сборке образа интерфейса папки desktop рядом нет.
const html = import.meta.glob<string>('../../../desktop/ui/*.html', { query: '?raw', import: 'default', eager: true })
const code = import.meta.glob('../../../desktop/ui/src/{start,settings}.ts')

export const pageMarkup = (name: 'start' | 'settings') =>
  new DOMParser().parseFromString(html[`../../../desktop/ui/${name}.html`] ?? '', 'text/html')

/** Открыть страницу программы: настоящая разметка, настоящий код, состояние — ответ на get_state. */
export async function openPage(name: 'start' | 'settings', state: unknown, look?: { language?: 'ru' | 'en'; theme?: 'dark' | 'light' | 'system' }) {
  tauri.calls = []
  tauri.events.clear()
  tauri.answer = (cmd) => (cmd === 'get_state' ? state : undefined)
  const doc = pageMarkup(name)
  document.body.replaceChildren(...doc.body.childNodes)
  document.title = doc.title
  Object.assign(window, { __HRA_LOOK__: look })
  vi.resetModules()
  await code[`../../../desktop/ui/src/${name}.ts`]?.()
  await vi.waitFor(() => { if (!tauri.calls.some((c) => c.cmd === 'get_state')) throw new Error('страница не спросила состояние') })
  tauri.calls = []
}

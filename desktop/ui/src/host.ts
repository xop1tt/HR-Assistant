// Связь локальных страниц (стартовая, настройки) с программой.
// Программа на WinUI: сообщения WebView2 (chrome.webview.postMessage), ответ — по номеру запроса,
// а изменения состояния — событием update-state. Прежняя версия на Tauri: её команды и события.
interface Reply { id?: string; event?: string; error: string; state: unknown }
interface WebView {
  postMessage(msg: unknown): void
  addEventListener(type: 'message', f: (e: { data: Reply }) => void): void
}

const webview = (window as unknown as { chrome?: { webview?: WebView } }).chrome?.webview
const waiting = new Map<string, { ok: (v: unknown) => void; fail: (e: string) => void }>()
const listeners = new Map<string, Set<(e: { payload: unknown }) => void>>()
let seq = 0

if (webview) {
  webview.addEventListener('message', (e) => {
    const r = e.data
    if (r?.id && waiting.has(r.id)) {
      const w = waiting.get(r.id)!
      waiting.delete(r.id)
      if (r.error) w.fail(r.error)
      else w.ok(r.state)
    } else if (r?.event) {
      listeners.get(r.event)?.forEach((f) => f({ payload: r.state }))
    }
  })
}

/** Команда программе. Ошибка — текст для пользователя. */
export async function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!webview) {
    const tauri = await import('@tauri-apps/api/core')
    return tauri.invoke<T>(cmd, args)
  }
  const id = `${Date.now().toString(36)}-${++seq}`
  return new Promise<T>((ok, fail) => {
    waiting.set(id, { ok: ok as (v: unknown) => void, fail })
    webview.postMessage({ id, cmd, args })
  })
}

/** Событие программы (update-state — новое состояние). */
export async function listen<T>(event: string, f: (e: { payload: T }) => void): Promise<void> {
  if (!webview) {
    const tauri = await import('@tauri-apps/api/event')
    await tauri.listen<T>(event, f)
    return
  }
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event)!.add(f as (e: { payload: unknown }) => void)
}

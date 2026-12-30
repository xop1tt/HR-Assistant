// Связь локальных страниц программы (стартовая, настройки) с оболочкой Tauri: команды и события.
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen } from '@tauri-apps/api/event'

/** Команда программе. Ошибка — текст для пользователя. */
export function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  return tauriInvoke<T>(cmd, args)
}

/** Событие программы (update-state — новое состояние). */
export async function listen<T>(event: string, f: (e: { payload: T }) => void): Promise<void> {
  await tauriListen<T>(event, f)
}

/** Запустить и не ждать. Своих ошибок не прячет: они идут в unhandledrejection. */
export function inBackground(job: Promise<unknown>): void {
  job.catch((error: unknown) => { throw error })
}

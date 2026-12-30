import { vi } from 'vitest'
import type { DesktopState } from '../../src/desktop'
import { page } from './setup'

// Настольная программа: страница шлёт ей команды переходом на /__desktop/<команда>, а она отвечает через window.__hraDesktopState.
export const desktopState = (patch: Partial<DesktopState> = {}): DesktopState => ({
  app_version: '0.6.4', settings: { server_url: '', channel: 'stable', auto_download: true, auto_install: true, check_on_start: true },
  updates_supported: true, install_label: 'Установить и перезапустить', phase: 'idle', available: null, error: '', last_check: 1_781_000_000, downloaded: 0, total: null,
  ready_version: null, server_error: '', connecting: false, mode: 'local', local_available: true, maximized: false, log_dir: 'C:\\Logs', crashes: [], ...patch,
})

export function startDesktop(patch: Partial<DesktopState> = {}) {
  const program = {
    state: desktopState(patch),
    commands: [] as { cmd: string; params: Record<string, string> }[],
    /** Ошибка, которой программа ответит на команду. */
    errors: {} as Record<string, string>,
    silent: false,
    /** Программа сама сообщает о новом состоянии (идёт загрузка, нашлось обновление). */
    push(next: Partial<DesktopState>) {
      this.state = { ...this.state, ...next }
      window.__hraDesktopState?.({ type: 'state', state: this.state })
    },
    names() { return this.commands.map((c) => c.cmd) },
    last(cmd: string) { return this.commands.findLast((c) => c.cmd === cmd)?.params },
  }
  window.__HRA_DESKTOP__ = true
  window.__HRA_TITLEBAR__ = true
  page.onAssign = (url) => {
    const address = new URL(url, 'http://localhost')
    if (!address.pathname.startsWith('/__desktop/')) return
    const { id = '', ...params } = Object.fromEntries(address.searchParams)
    const cmd = address.pathname.slice('/__desktop/'.length)
    program.commands.push({ cmd, params })
    if (program.silent) return
    queueMicrotask(() => window.__hraDesktopState?.({ type: 'state', state: program.state, reply: { id, error: program.errors[cmd] ?? '' } }))
  }
  // Программа помечает окно до загрузки страницы, поэтому модули интерфейса загружаются заново.
  vi.resetModules()
  return program
}
export function stopDesktop() {
  delete window.__HRA_DESKTOP__
  delete window.__HRA_TITLEBAR__
  delete window.__hraDesktopState
  vi.resetModules()
}

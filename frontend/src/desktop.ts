import { inBackground } from './inBackground'
import { tr } from './i18n'
import { useEffect, useSyncExternalStore } from 'react'
import { noop } from './noop'

// Интерфейс внутри настольной программы. Программа помечает своё окно до загрузки страницы
// (initialization script). Команд программы у страницы нет: она переходит на служебный адрес
// /__desktop/<команда>, программа перехватывает переход (страница остаётся на месте), выполняет
// команду и отвечает вызовом window.__hraDesktopState({ type: 'state', state, reply }).
declare global {
  interface Window {
    __HRA_DESKTOP__?: boolean
    // Окно программы без системной рамки: заголовок с кнопками рисует интерфейс (TitleBar.tsx).
    __HRA_TITLEBAR__?: boolean
    // Ответ программе: у этого интерфейса свой заголовок. У интерфейса старой версии его нет, и программа вернёт рамку.
    __hraTitlebar?: boolean
    __hraDesktopState?: (msg: DesktopMessage) => void
    __hraDesktopOpen?: (section: string) => void
    // Окно ключа провайдера ИИ: программа передаёт то, что человек там скопировал.
    __hraDesktopKey?: (text: string) => void
    // Ответ на команду hello: человек подтвердил себя в Windows Hello (token), отказался (пусто) или не смог (error).
    __hraDesktopHello?: (answer: { token: string; error: string }) => void
  }
}

export type Channel = 'stable' | 'beta'
export type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing'

export interface DesktopSettings { server_url: string; channel: Channel; auto_download: boolean; auto_install: boolean; check_on_start?: boolean; language?: string; theme?: string }

export interface DesktopState {
  app_version: string
  settings: DesktopSettings
  updates_supported: boolean
  install_label: string
  phase: UpdatePhase
  available: { version: string; notes: string | null; date: string | null } | null
  error: string
  last_check: number | null
  downloaded: number
  total: number | null
  ready_version: string | null
  server_error: string
  connecting: boolean
  mode: 'local' | 'server'
  maximized?: boolean
  local_available: boolean
  // Программа умеет подтверждать хозяина компьютера через Windows Hello (у старых версий поля нет).
  hello?: boolean
  // Поля появились в версии с политикой администратора; у старых версий программы их нет.
  // auto — обновляется сама; notify — только сообщает (программу поставил администратор); off — выключены.
  update_mode?: 'auto' | 'notify' | 'off'
  locked?: DesktopLocked
  managed?: boolean
  log_dir?: string
  // Отчёты о прошлых сбоях (заполняются по команде crashes).
  crashes?: unknown[]
}

export interface DesktopLocked {
  server_url: boolean; channel: boolean; updates: boolean; auto_download: boolean; auto_install: boolean; proxy: boolean
}

const NO_LOCKS: DesktopLocked = { server_url: false, channel: false, updates: false, auto_download: false, auto_install: false, proxy: false }
/** Какие настройки задал администратор (политика): их нельзя изменить. */
export const lockedOf = (s: DesktopState): DesktopLocked => s.locked ?? NO_LOCKS
export const MANAGED_HINT = tr('Задано администратором компании')

interface DesktopMessage { type: 'state'; state: DesktopState; reply?: { id: string; error: string } }

export const isDesktop = () => window.__HRA_DESKTOP__ === true
export const hasOwnTitleBar = () => isDesktop() && window.__HRA_TITLEBAR__ === true
window.__hraTitlebar = true

let state: DesktopState | null = null
/** Последнее известное состояние программы вне компонентов. */
export const desktopState = () => state
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
const waiting = new Map<string, (error: string) => void>()
let seq = 0
// Команды по одной: новый переход до ответа программы мог бы отменить предыдущий.
let chain: Promise<unknown> = Promise.resolve()

if (isDesktop()) {
  window.__hraDesktopState = (msg) => {
    if (msg?.type !== 'state') return
    state = msg.state
    listeners.forEach((f) => f())
    if (msg.reply) {
      waiting.get(msg.reply.id)?.(msg.reply.error)
      waiting.delete(msg.reply.id)
    }
  }
}

/** Команда программе. Возвращает текст ошибки (пусто — выполнено). */
export function desktopCommand(cmd: 'state' | 'save' | 'check' | 'install' | 'retry' | 'logs' | 'browse' | 'browse-close' | 'crashes' | 'crashes-clear' | 'win' | 'look' | 'hello',
  params: Record<string, string | boolean> = {}): Promise<string> {
  if (!isDesktop()) return Promise.resolve(tr('Доступно только в настольной программе'))
  const run = () => new Promise<string>((resolve) => {
    const id = `${Date.now().toString(36)}-${++seq}`
    const query = new URLSearchParams({ id })
    Object.entries(params).forEach(([k, v]) => query.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : v))
    const timer = setTimeout(() => {
      waiting.delete(id)
      resolve(tr('Программа не ответила. Если это повторится, перезапустите её.'))
    }, 8000)
    waiting.set(id, (error) => { clearTimeout(timer); resolve(error) })
    window.location.assign(`/__desktop/${cmd}?${query}`)
  })
  const next = chain.then(run, run)
  chain = next
  return next
}

/** Состояние программы (обновления, режим работы) и его изменения. */
export function useDesktop(): DesktopState | null {
  useEffect(() => { if (isDesktop() && !state) inBackground(desktopCommand('state')) }, [])
  return useSyncExternalStore(subscribe, desktopState)
}

/** Программа просит открыть настройки (меню «Настройки…» или «Проверить обновления»). */
export function onDesktopOpen(f: (section: string) => void): () => void {
  if (!isDesktop()) return noop
  window.__hraDesktopOpen = f
  return () => { if (window.__hraDesktopOpen === f) delete window.__hraDesktopOpen }
}

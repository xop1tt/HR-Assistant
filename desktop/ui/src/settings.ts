import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

type Channel = 'stable' | 'beta'
interface Settings { server_url: string; channel: Channel; auto_download: boolean; auto_install: boolean }
interface State {
  app_version: string
  settings: Settings
  updates_supported: boolean
  install_label: string
  phase: 'idle' | 'checking' | 'downloading' | 'ready' | 'installing'
  available: { version: string; notes: string | null; date: string | null } | null
  error: string
  last_check: number | null
  downloaded: number
  total: number | null
  ready_version: string | null
  server_error: string
  connecting: boolean
  mode: 'local' | 'server'
  local_available: boolean
  silent_install: boolean
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const show = (el: HTMLElement, on: boolean) => { el.hidden = !on }
let state: State | null = null
let busy = false
// Пользователь выбрал «Сервер компании», но адрес ещё не ввёл.
let wantServer = false

function render(s: State) {
  state = s
  $('app-version').textContent = s.app_version
  const url = $<HTMLInputElement>('server-url')
  if (document.activeElement !== url) url.value = s.settings.server_url
  const server = s.mode === 'server' || wantServer
  document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => {
    r.checked = r.value === (server ? 'server' : 'local')
    r.disabled = s.connecting || (r.value === 'local' && !s.local_available)
    r.closest('.mode')!.classList.toggle('on', r.checked)
  })
  show($('no-local'), !s.local_available)
  show($('server-form'), server)
  $('server-error').textContent = s.server_error
  show($('server-error'), !!s.server_error)
  show($('retry-row'), !!s.server_error && !s.connecting)
  show($('connecting'), s.connecting)
  $<HTMLButtonElement>('connect').disabled = s.connecting
  show($('no-key'), !s.updates_supported)

  const updatesOn = s.updates_supported && !busy
  document.querySelectorAll<HTMLInputElement>('input[name=channel]').forEach((r) => {
    r.checked = r.value === s.settings.channel
    r.disabled = !updatesOn
    r.closest('.channel')!.classList.toggle('on', r.checked)
  })
  const auto = $<HTMLInputElement>('auto-download')
  auto.checked = s.settings.auto_download
  auto.disabled = !updatesOn
  const autoInstall = $<HTMLInputElement>('auto-install')
  autoInstall.checked = s.settings.auto_install
  autoInstall.disabled = !updatesOn || !s.settings.auto_download
  show($('auto-install-row'), s.silent_install)

  const a = s.available
  const ready = s.phase === 'ready' && s.ready_version
  let text = s.last_check ? 'Установлена последняя версия канала.' : 'Ещё не проверялось'
  if (s.phase === 'checking') text = 'Проверяем канал…'
  else if (s.phase === 'downloading') text = `Скачиваем ${a?.version ?? 'обновление'} и сверяем контрольную сумму…`
  else if (s.phase === 'installing') text = 'Запускаем установку…'
  else if (ready) text = s.silent_install && s.settings.auto_install
    ? `Версия ${s.ready_version} скачана и проверена. Установится, когда вы закроете программу, или установите сейчас.`
    : `Версия ${s.ready_version} скачана, контрольная сумма SHA-256 совпала. Установите, когда удобно.`
  else if (a) text = `Доступна версия ${a.version}${a.version.includes('-') ? ' (бета)' : ''}.`
  const status = $('status')
  status.textContent = text
  status.classList.toggle('ok', !!ready)

  const progress = $<HTMLProgressElement>('progress')
  show(progress, s.phase === 'downloading')
  if (s.total) { progress.max = s.total; progress.value = s.downloaded } else progress.removeAttribute('value')

  const notes = $('notes')
  notes.textContent = a?.notes ? `Что нового:\n${a.notes.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')}` : ''
  show(notes, !!a?.notes)
  $('error').textContent = s.error
  show($('error'), !!s.error)

  const idle = s.phase === 'idle' || s.phase === 'ready'
  $<HTMLButtonElement>('check').disabled = !s.updates_supported || !idle || busy
  show($('download'), s.phase === 'idle' && !!a && !ready)
  show($('install'), !!ready)
  $('install').textContent = s.install_label || 'Установить'
  $('last-check').textContent = s.last_check
    ? `Последняя проверка: ${new Date(s.last_check * 1000).toLocaleString('ru-RU')}` : ''
}

async function save(patch: Partial<Settings>) {
  if (!state) return
  busy = true
  try {
    render(await invoke<State>('save_settings', { settings: { ...state.settings, ...patch } }))
  } catch (e) {
    render({ ...state, error: String(e) })
  } finally {
    busy = false
    if (state) render(state)
  }
}

// Бету пользователь включает только сам и только после подтверждения.
document.querySelectorAll<HTMLInputElement>('input[name=channel]').forEach((r) => r.addEventListener('change', () => {
  if (!state) return
  if (r.value === 'beta') {
    render(state) // радиокнопка остаётся на текущем канале до подтверждения
    show($('beta-confirm'), true)
    $('beta-yes').focus()
    return
  }
  save({ channel: 'stable' })
}))
$('beta-yes').addEventListener('click', () => { show($('beta-confirm'), false); save({ channel: 'beta' }) })
$('beta-no').addEventListener('click', () => show($('beta-confirm'), false))
$<HTMLInputElement>('auto-download').addEventListener('change', (e) => save({ auto_download: (e.target as HTMLInputElement).checked }))
$<HTMLInputElement>('auto-install').addEventListener('change', (e) => save({ auto_install: (e.target as HTMLInputElement).checked }))
// Назад к рабочему месту: программа открывает его заново (движок или сервер из настроек).
$('back').addEventListener('click', () => invoke('retry_open'))
$('server-form').addEventListener('submit', (e) => { e.preventDefault(); save({ server_url: $<HTMLInputElement>('server-url').value }) })
document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => r.addEventListener('change', () => {
  if (!state) return
  if (r.value === 'server') {
    wantServer = true
    render(state)
    $('server-url').focus()
    return
  }
  wantServer = false
  save({ server_url: '' })
}))
$('retry').addEventListener('click', () => invoke('retry_open'))
$('check').addEventListener('click', () => invoke('check_now', { download: false }))
$('download').addEventListener('click', () => invoke('check_now', { download: true }))
$('install').addEventListener('click', () => invoke('install_update').catch((e) => state && render({ ...state, error: String(e) })))

listen<State>('update-state', (e) => render(e.payload))
invoke<State>('get_state').then(render)

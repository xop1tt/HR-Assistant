import { inBackground, invoke, listen } from './host'
import { locale, setLook, t, type Look } from './look'

type Channel = 'stable' | 'beta'
interface Settings extends Look { server_url: string; channel: Channel; auto_download: boolean; auto_install: boolean }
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
  update_mode: 'auto' | 'notify' | 'off'
  locked: { server_url: boolean; channel: boolean; updates: boolean; auto_download: boolean; auto_install: boolean; proxy: boolean }
  managed: boolean
  log_dir: string
}

const lock = (el: HTMLElement, locked: boolean) => {
  if (locked) el.title = t('Задано администратором компании')
  else el.removeAttribute('title')
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const show = (el: HTMLElement, on: boolean) => { el.hidden = !on }
let state: State | null = null
let busy = false
// Пользователь выбрал «Сервер компании», но адрес ещё не ввёл.
let wantServer = false

// Подпись или карточка вокруг поля: в разметке settings.html она есть у каждого такого поля.
const wrap = (el: HTMLElement, selector: string) => el.closest<HTMLElement>(selector) ?? el

/** Режим работы: на этом компьютере или сервер компании. */
function renderMode(s: State) {
  const url = byId<HTMLInputElement>('server-url')
  if (document.activeElement !== url) url.value = s.settings.server_url
  const server = s.mode === 'server' || wantServer
  document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => {
    r.checked = r.value === (server ? 'server' : 'local')
    r.disabled = s.connecting || s.locked.server_url || (r.value === 'local' && !s.local_available)
    wrap(r, '.mode').classList.toggle('on', r.checked)
    lock(wrap(r, '.mode'), s.locked.server_url)
  })
  url.disabled = s.locked.server_url
  show(byId('no-local'), !s.local_available)
  show(byId('server-form'), server)
  byId('server-error').textContent = s.server_error
  show(byId('server-error'), Boolean(s.server_error))
  show(byId('retry-row'), Boolean(s.server_error) && !s.connecting)
  show(byId('connecting'), s.connecting)
  byId<HTMLButtonElement>('connect').disabled = s.connecting || s.locked.server_url
}

function managedText(s: State): string {
  if (s.update_mode === 'off' && s.locked.updates) return t('Автоматические обновления выключены администратором компании.')
  if (s.update_mode === 'notify') return t('Программа установлена администратором на этот компьютер: она сообщит о новой версии, а установит её администратор.')
  return ''
}

/** Канал обновлений и флажки «скачивать» и «устанавливать». */
function renderUpdateSettings(s: State, notifyOnly: boolean) {
  show(byId('no-key'), !s.updates_supported && !s.locked.updates)
  const managed = byId('update-managed')
  managed.textContent = managedText(s)
  show(managed, Boolean(managed.textContent))
  const updatesOn = s.updates_supported && !busy
  document.querySelectorAll<HTMLInputElement>('input[name=channel]').forEach((r) => {
    r.checked = r.value === s.settings.channel
    r.disabled = !updatesOn || s.locked.channel
    wrap(r, '.channel').classList.toggle('on', r.checked)
    lock(wrap(r, '.channel'), s.locked.channel)
  })
  const auto = byId<HTMLInputElement>('auto-download')
  auto.checked = s.settings.auto_download
  auto.disabled = !updatesOn || s.locked.auto_download
  lock(wrap(auto, 'label'), s.locked.auto_download)
  show(wrap(auto, 'label'), !notifyOnly)
  const autoInstall = byId<HTMLInputElement>('auto-install')
  autoInstall.checked = s.settings.auto_install
  autoInstall.disabled = !updatesOn || !s.settings.auto_download || s.locked.auto_install
  lock(wrap(autoInstall, 'label'), s.locked.auto_install)
  show(byId('auto-install-row'), !notifyOnly)
}

const isReady = (s: State) => s.phase === 'ready' && Boolean(s.ready_version)

function statusText(s: State): string {
  const available = s.available
  if (s.phase === 'checking') return t('Проверяем канал…')
  if (s.phase === 'downloading') return t`Скачиваем ${available?.version ?? t('обновление')} и сверяем контрольную сумму…`
  if (s.phase === 'installing') return t('Запускаем установку…')
  if (isReady(s)) {
    return s.settings.auto_install
      ? t`Версия ${s.ready_version} скачана и проверена. Установится, когда вы закроете программу, или установите сейчас.`
      : t`Версия ${s.ready_version} скачана, контрольная сумма SHA-256 совпала. Установите, когда удобно.`
  }
  if (available) return available.version.includes('-') ? t`Доступна версия ${available.version} (Beta).` : t`Доступна версия ${available.version}.`
  return s.last_check ? t('Установлена последняя версия канала.') : t('Ещё не проверялось')
}

/** Ход обновления: состояние, что нового, ошибка. */
function renderProgress(s: State) {
  const status = byId('status')
  status.textContent = statusText(s)
  status.classList.toggle('ok', isReady(s))
  const progress = byId<HTMLProgressElement>('progress')
  show(progress, s.phase === 'downloading')
  if (s.total) { progress.max = s.total; progress.value = s.downloaded } else progress.removeAttribute('value')
  const notes = byId('notes')
  const text = s.available?.notes ?? ''
  notes.textContent = text && `${t('Что нового:')}\n${text.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')}`
  show(notes, Boolean(text))
  byId('error').textContent = s.error
  show(byId('error'), Boolean(s.error))
}

function renderButtons(s: State, notifyOnly: boolean) {
  const ready = isReady(s)
  const idle = s.phase === 'idle' || s.phase === 'ready'
  byId<HTMLButtonElement>('check').disabled = !s.updates_supported || !idle || busy
  show(byId('download'), s.phase === 'idle' && Boolean(s.available) && !ready && !notifyOnly)
  show(byId('install'), ready && !notifyOnly)
  byId('install').textContent = s.install_label || t('Установить')
  byId('last-check').textContent = s.last_check
    ? t`Последняя проверка: ${new Date(s.last_check * 1000).toLocaleString(locale())}` : ''
}

function render(s: State) {
  setLook(s.settings)
  state = s
  byId('app-version').textContent = s.app_version
  show(byId('managed'), s.managed)
  byId('log-dir').textContent = s.log_dir
  renderMode(s)
  const notifyOnly = s.update_mode !== 'auto'
  renderUpdateSettings(s, notifyOnly)
  renderProgress(s)
  renderButtons(s, notifyOnly)
}

/** Команда программе. Отказ (папка журналов не открылась, установка не началась) виден на странице, а не теряется. */
function run(cmd: string, args?: Record<string, unknown>) {
  invoke(cmd, args).catch((e: unknown) => { if (state) render({ ...state, error: String(e) }) })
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
    show(byId('beta-confirm'), true)
    byId('beta-yes').focus()
    return
  }
  inBackground(save({ channel: 'stable' }))
}))
byId('beta-yes').addEventListener('click', () => { show(byId('beta-confirm'), false); inBackground(save({ channel: 'beta' })) })
byId('beta-no').addEventListener('click', () => show(byId('beta-confirm'), false))
byId<HTMLInputElement>('auto-download').addEventListener('change', (e) => { inBackground(save({ auto_download: (e.target as HTMLInputElement).checked })) })
byId<HTMLInputElement>('auto-install').addEventListener('change', (e) => { inBackground(save({ auto_install: (e.target as HTMLInputElement).checked })) })
// Назад к рабочему месту: программа открывает его заново (движок или сервер из настроек).
byId('back').addEventListener('click', () => run('retry_open'))
byId('server-form').addEventListener('submit', (e) => { e.preventDefault(); inBackground(save({ server_url: byId<HTMLInputElement>('server-url').value })) })
document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => r.addEventListener('change', () => {
  if (!state) return
  if (r.value === 'server') {
    wantServer = true
    render(state)
    byId('server-url').focus()
    return
  }
  wantServer = false
  inBackground(save({ server_url: '' }))
}))
byId('retry').addEventListener('click', () => run('retry_open'))
byId('logs').addEventListener('click', () => run('open_log_folder'))
byId('check').addEventListener('click', () => run('check_now', { download: false }))
byId('download').addEventListener('click', () => run('check_now', { download: true }))
byId('install').addEventListener('click', () => run('install_update'))

inBackground(listen<State>('update-state', (e) => render(e.payload)))
inBackground(invoke<State>('get_state').then(render))

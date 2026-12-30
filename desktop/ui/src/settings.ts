import { invoke, listen } from './host'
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

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const show = (el: HTMLElement, on: boolean) => { el.hidden = !on }
let state: State | null = null
let busy = false
// Пользователь выбрал «Сервер компании», но адрес ещё не ввёл.
let wantServer = false

function render(s: State) {
  setLook(s.settings)
  state = s
  $('app-version').textContent = s.app_version
  const url = $<HTMLInputElement>('server-url')
  if (document.activeElement !== url) url.value = s.settings.server_url
  const server = s.mode === 'server' || wantServer
  document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => {
    r.checked = r.value === (server ? 'server' : 'local')
    r.disabled = s.connecting || s.locked.server_url || (r.value === 'local' && !s.local_available)
    r.closest('.mode')!.classList.toggle('on', r.checked)
    lock(r.closest('.mode')!, s.locked.server_url)
  })
  url.disabled = s.locked.server_url
  show($('managed'), s.managed)
  $('log-dir').textContent = s.log_dir
  show($('no-local'), !s.local_available)
  show($('server-form'), server)
  $('server-error').textContent = s.server_error
  show($('server-error'), !!s.server_error)
  show($('retry-row'), !!s.server_error && !s.connecting)
  show($('connecting'), s.connecting)
  $<HTMLButtonElement>('connect').disabled = s.connecting || s.locked.server_url
  show($('no-key'), !s.updates_supported && !s.locked.updates)
  const managedUpdates = $('update-managed')
  managedUpdates.textContent = s.update_mode === 'off' && s.locked.updates
    ? t('Автоматические обновления выключены администратором компании.')
    : s.update_mode === 'notify'
      ? t('Программа установлена администратором на этот компьютер: она сообщит о новой версии, а установит её администратор.')
      : ''
  show(managedUpdates, !!managedUpdates.textContent)
  const notifyOnly = s.update_mode !== 'auto'

  const updatesOn = s.updates_supported && !busy
  document.querySelectorAll<HTMLInputElement>('input[name=channel]').forEach((r) => {
    r.checked = r.value === s.settings.channel
    r.disabled = !updatesOn || s.locked.channel
    r.closest('.channel')!.classList.toggle('on', r.checked)
    lock(r.closest('.channel')!, s.locked.channel)
  })
  const auto = $<HTMLInputElement>('auto-download')
  auto.checked = s.settings.auto_download
  auto.disabled = !updatesOn || s.locked.auto_download
  lock(auto.closest('label')!, s.locked.auto_download)
  show(auto.closest('label')!, !notifyOnly)
  const autoInstall = $<HTMLInputElement>('auto-install')
  autoInstall.checked = s.settings.auto_install
  autoInstall.disabled = !updatesOn || !s.settings.auto_download || s.locked.auto_install
  lock(autoInstall.closest('label')!, s.locked.auto_install)
  show($('auto-install-row'), !notifyOnly)

  const a = s.available
  const ready = s.phase === 'ready' && s.ready_version
  let text = s.last_check ? t('Установлена последняя версия канала.') : t('Ещё не проверялось')
  if (s.phase === 'checking') text = t('Проверяем канал…')
  else if (s.phase === 'downloading') text = t`Скачиваем ${a?.version ?? t('обновление')} и сверяем контрольную сумму…`
  else if (s.phase === 'installing') text = t('Запускаем установку…')
  else if (ready) text = s.settings.auto_install
    ? t`Версия ${s.ready_version} скачана и проверена. Установится, когда вы закроете программу, или установите сейчас.`
    : t`Версия ${s.ready_version} скачана, контрольная сумма SHA-256 совпала. Установите, когда удобно.`
  else if (a) text = a.version.includes('-') ? t`Доступна версия ${a.version} (Beta).` : t`Доступна версия ${a.version}.`
  const status = $('status')
  status.textContent = text
  status.classList.toggle('ok', !!ready)

  const progress = $<HTMLProgressElement>('progress')
  show(progress, s.phase === 'downloading')
  if (s.total) { progress.max = s.total; progress.value = s.downloaded } else progress.removeAttribute('value')

  const notes = $('notes')
  notes.textContent = a?.notes ? t('Что нового:') + `\n${a.notes.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')}` : ''
  show(notes, !!a?.notes)
  $('error').textContent = s.error
  show($('error'), !!s.error)

  const idle = s.phase === 'idle' || s.phase === 'ready'
  $<HTMLButtonElement>('check').disabled = !s.updates_supported || !idle || busy
  show($('download'), s.phase === 'idle' && !!a && !ready && !notifyOnly)
  show($('install'), !!ready && !notifyOnly)
  $('install').textContent = s.install_label || t('Установить')
  $('last-check').textContent = s.last_check
    ? t`Последняя проверка: ${new Date(s.last_check * 1000).toLocaleString(locale())}` : ''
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
    show($('beta-confirm'), true)
    $('beta-yes').focus()
    return
  }
  void save({ channel: 'stable' })
}))
$('beta-yes').addEventListener('click', () => { show($('beta-confirm'), false); void save({ channel: 'beta' }) })
$('beta-no').addEventListener('click', () => show($('beta-confirm'), false))
$<HTMLInputElement>('auto-download').addEventListener('change', (e) => { void save({ auto_download: (e.target as HTMLInputElement).checked }) })
$<HTMLInputElement>('auto-install').addEventListener('change', (e) => { void save({ auto_install: (e.target as HTMLInputElement).checked }) })
// Назад к рабочему месту: программа открывает его заново (движок или сервер из настроек).
$('back').addEventListener('click', () => run('retry_open'))
$('server-form').addEventListener('submit', (e) => { e.preventDefault(); void save({ server_url: $<HTMLInputElement>('server-url').value }) })
document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => r.addEventListener('change', () => {
  if (!state) return
  if (r.value === 'server') {
    wantServer = true
    render(state)
    $('server-url').focus()
    return
  }
  wantServer = false
  void save({ server_url: '' })
}))
$('retry').addEventListener('click', () => run('retry_open'))
$('logs').addEventListener('click', () => run('open_log_folder'))
$('check').addEventListener('click', () => run('check_now', { download: false }))
$('download').addEventListener('click', () => run('check_now', { download: true }))
$('install').addEventListener('click', () => run('install_update'))

void listen<State>('update-state', (e) => render(e.payload))
void invoke<State>('get_state').then(render)

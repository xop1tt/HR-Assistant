import { invoke, listen } from './host'
import { setLook, t, type Look } from './look'

// Стартовая страница главного окна: пока запускается локальный движок или проверяется сервер,
// а при ошибке — причина, «Повторить» и, если не открылся сервер, «Работать на этом компьютере».
// Настроек здесь нет: они открываются в запущенной программе («Настройки → Программа»).
interface State {
  server_error: string; connecting: boolean; mode: 'local' | 'server'; settings: { server_url: string } & Look
  local_available: boolean; locked?: { server_url: boolean }
  // Проверка обновлений перед запуском.
  startup_check?: boolean; phase?: 'idle' | 'checking' | 'downloading' | 'ready' | 'installing'
  available?: { version: string } | null; downloaded?: number; total?: number | null
}

const $ = (id: string) => document.getElementById(id) as HTMLElement

function render(s: State) {
  setLook(s.settings)
  const failed = !!s.server_error && !s.connecting
  $('loading').hidden = failed
  $('failed').hidden = !failed
  $('error').textContent = s.server_error
  const updating = !failed && !!s.startup_check
  const v = s.available?.version
  const progress = $('progress') as HTMLProgressElement
  if (updating && s.phase === 'downloading') {
    $('title').textContent = v ? t`Скачиваем обновление ${v}…` : t('Скачиваем обновление…')
    if (s.total) { progress.max = s.total; progress.value = s.downloaded ?? 0 } else progress.removeAttribute('value')
  } else if (updating && s.phase === 'installing') {
    $('title').textContent = v ? t`Устанавливаем обновление ${v}…` : t('Устанавливаем обновление…')
  } else if (updating) {
    $('title').textContent = t('Проверяем обновления…')
  } else {
    $('title').textContent = s.mode === 'server' ? t`Подключаемся к ${s.settings.server_url}…` : t('Запускаем программу…')
  }
  progress.hidden = !(updating && s.phase === 'downloading')
  $('skip').hidden = !(updating && s.phase === 'downloading')
  $('hint').textContent = updating
    ? (s.phase === 'installing' ? t('Программа закроется и откроется снова уже в новой версии.')
      : s.phase === 'downloading' ? t('Потом программа поставит обновление и откроется уже в новой версии.')
      : t('Если новой версии нет, программа сразу откроется.'))
    : t('Первый запуск может занять до минуты.')
  $('hint').hidden = !updating && s.mode === 'server'
  // Сервер не открылся — можно работать без него. Не предлагаем, если адрес задал администратор
  // или в установке нет локального движка.
  const canLocal = s.mode === 'server' && s.local_available && !s.locked?.server_url
  $('local').hidden = !canLocal
  $('local-hint').hidden = !canLocal
  if (!failed) $('action-error').hidden = true
}

function showError(e: unknown) {
  $('action-error').textContent = String(e)
  $('action-error').hidden = false
}

$('retry').addEventListener('click', () => invoke('retry_open').catch(showError))
$('local').addEventListener('click', () => invoke('use_local').catch(showError))
$('logs').addEventListener('click', () => invoke('open_log_folder').catch(showError))
$('skip').addEventListener('click', () => invoke('skip_update').catch(showError))
void listen<State>('update-state', (e) => render(e.payload))
void invoke<State>('get_state').then(render)

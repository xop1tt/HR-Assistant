import { inBackground, invoke, listen } from './host'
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

const byId = (id: string) => document.getElementById(id) as HTMLElement

function render(s: State) {
  setLook(s.settings)
  const failed = Boolean(s.server_error) && !s.connecting
  byId('loading').hidden = failed
  byId('failed').hidden = !failed
  byId('error').textContent = s.server_error
  const updating = !failed && Boolean(s.startup_check)
  const version = s.available?.version
  const progress = byId('progress') as HTMLProgressElement
  if (updating && s.phase === 'downloading') {
    byId('title').textContent = version ? t`Скачиваем обновление ${version}…` : t('Скачиваем обновление…')
    if (s.total) { progress.max = s.total; progress.value = s.downloaded ?? 0 } else progress.removeAttribute('value')
  } else if (updating && s.phase === 'installing') {
    byId('title').textContent = version ? t`Устанавливаем обновление ${version}…` : t('Устанавливаем обновление…')
  } else if (updating) {
    byId('title').textContent = t('Проверяем обновления…')
  } else {
    byId('title').textContent = s.mode === 'server' ? t`Подключаемся к ${s.settings.server_url}…` : t('Запускаем программу…')
  }
  progress.hidden = !(updating && s.phase === 'downloading')
  byId('skip').hidden = !(updating && s.phase === 'downloading')
  byId('hint').textContent = updating
    ? (s.phase === 'installing' ? t('Программа закроется и откроется снова уже в новой версии.')
      : s.phase === 'downloading' ? t('Потом программа поставит обновление и откроется уже в новой версии.')
      : t('Если новой версии нет, программа сразу откроется.'))
    : t('Первый запуск может занять до минуты.')
  byId('hint').hidden = !updating && s.mode === 'server'
  // Сервер не открылся — можно работать без него. Не предлагаем, если адрес задал администратор
  // или в установке нет локального движка.
  const canLocal = s.mode === 'server' && s.local_available && !s.locked?.server_url
  byId('local').hidden = !canLocal
  byId('local-hint').hidden = !canLocal
  if (!failed) byId('action-error').hidden = true
}

function showError(e: unknown) {
  byId('action-error').textContent = String(e)
  byId('action-error').hidden = false
}

byId('retry').addEventListener('click', () => invoke('retry_open').catch(showError))
byId('local').addEventListener('click', () => invoke('use_local').catch(showError))
byId('logs').addEventListener('click', () => invoke('open_log_folder').catch(showError))
byId('skip').addEventListener('click', () => invoke('skip_update').catch(showError))
inBackground(listen<State>('update-state', (e) => render(e.payload)))
inBackground(invoke<State>('get_state').then(render))

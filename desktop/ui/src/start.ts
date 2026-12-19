import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

// Стартовая страница главного окна: пока запускается локальный движок или проверяется сервер,
// а при ошибке — причина, «Повторить» и, если не открылся сервер, «Работать на этом компьютере».
// Настроек здесь нет: они открываются в запущенной программе («Настройки → Программа»).
interface State {
  server_error: string; connecting: boolean; mode: 'local' | 'server'; settings: { server_url: string }
  local_available: boolean; locked?: { server_url: boolean }
}

const $ = (id: string) => document.getElementById(id) as HTMLElement

function render(s: State) {
  const failed = !!s.server_error && !s.connecting
  $('loading').hidden = failed
  $('failed').hidden = !failed
  $('error').textContent = s.server_error
  $('title').textContent = s.mode === 'server' ? `Подключаемся к ${s.settings.server_url}…` : 'Запускаем программу…'
  $('hint').hidden = s.mode === 'server'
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
listen<State>('update-state', (e) => render(e.payload))
invoke<State>('get_state').then(render)

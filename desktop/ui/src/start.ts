import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

// Стартовая страница главного окна: пока запускается локальный движок или проверяется сервер,
// а при ошибке — причина и кнопки «Повторить» и «Настройки».
interface State { server_error: string; connecting: boolean; mode: 'local' | 'server'; settings: { server_url: string } }

const $ = (id: string) => document.getElementById(id) as HTMLElement

function render(s: State) {
  const failed = !!s.server_error && !s.connecting
  $('loading').hidden = failed
  $('failed').hidden = !failed
  $('error').textContent = s.server_error
  $('title').textContent = s.mode === 'server' ? `Подключаемся к ${s.settings.server_url}…` : 'Запускаем программу…'
  $('hint').hidden = s.mode === 'server'
}

$('retry').addEventListener('click', () => invoke('retry_open'))
$('settings').addEventListener('click', () => invoke('open_settings_window'))
$('logs').addEventListener('click', () => invoke('open_log_folder'))
listen<State>('update-state', (e) => render(e.payload))
invoke<State>('get_state').then(render)

import { useEffect, useState } from 'react'
import { api } from '../api'
import { plural } from '../ui'
import type { SystemStatus, TransferProgress, User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'
import { isDesktop, openDesktopSettings } from '../desktop'

// Общая точка входа в настройки: программа (обновления, подключение к серверу), ИИ, сотрудники.
export function SettingsPage({ user, go, onChangePassword, onClose }: {
  user: User; go: (r: Route) => void; onChangePassword: () => void; onClose: () => void
}) {
  const admin = user.role === 'admin'
  const [transfer, setTransfer] = useState(false)
  if (transfer) return <TransferDialog onClose={() => setTransfer(false)} />
  const item = (icon: IconName, title: string, text: string, onClick: () => void) => (
    <button className="settings-item" onClick={onClick}>
      <Icon name={icon} />
      <span><span className="b">{title}</span><br /><span className="muted small">{text}</span></span>
    </button>
  )
  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="wizard-card">
        <header className="wizard-head">
          <h1 id="settings-title">Настройки</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        <div className="wizard-body stack">
          <p className="muted">
            {user.local_mode
              ? 'Программа работает на этом компьютере: данные хранятся только здесь, сервер не нужен.'
              : `Сервер организации «${user.organization_name}».`}
          </p>
          <div className="settings-list">
            {isDesktop() && item('gear', 'Программа', 'Обновления, канал stable или beta, подключение к серверу компании', openDesktopSettings)}
            {admin && item('chip', 'ИИ и расходы', 'Провайдеры и ключи, модели, бюджет и лимиты', () => go({ page: 'ai' }))}
            {admin && !user.local_mode && item('org', 'Пользователи', 'Приглашения по ссылке, роли, отключение доступа', () => go({ page: 'users' }))}
            {admin && user.local_mode && item('upload', 'Перенести на сервер', 'Отправить вакансии, резюме и отчёты с этого компьютера на сервер компании', () => setTransfer(true))}
            {item('chart', 'Отчёты и данные', 'Аналитика, журнал действий, срок хранения резюме', () => go({ page: 'reports' }))}
            {!user.local_mode && item('lock', 'Пароль', 'Сменить пароль входа', onChangePassword)}
          </div>
          {admin && <SystemCard />}
          {!isDesktop() && user.local_mode && <p className="muted small">Настройки программы открываются в окне программы.</p>}
        </div>
      </div>
    </div>
  )
}

const dur = (sec: number) => sec < 120 ? `${sec} с` : sec < 7200 ? `${Math.round(sec / 60)} мин` : `${Math.round(sec / 3600)} ч`

// Состояние системы для владельца: очередь, ошибки, расход за сутки, провайдеры ИИ.
function SystemCard() {
  const [s, setS] = useState<SystemStatus | null>(null)
  useEffect(() => {
    const load = () => api.systemStatus().then(setS).catch(() => setS(null))
    load()
    const t = setInterval(load, 15000)
    return () => clearInterval(t)
  }, [])
  if (!s) return null
  const events = Object.values(s.router).reduce((a, x) => {
    Object.entries(x).forEach(([k, v]) => { a[k] = (a[k] ?? 0) + v })
    return a
  }, {} as Record<string, number>)
  const errors = Object.entries(events).filter(([k]) => k.startsWith('error_')).reduce((a, [, v]) => a + v, 0)
  const warn = s.queue.failed_24h > 0 || s.candidates.error > 0 || s.queue.oldest_queued_seconds > 600 || s.providers.some((p) => p.status === 'down')
  return (
    <section className="stack-s system-card" aria-labelledby="sys-h">
      <div className="row between">
        <h2 id="sys-h">Состояние системы</h2>
        <span className={`small b ${warn ? 'tag-bad-fg' : 'tag-good-fg'}`}>{warn ? 'есть что проверить' : 'всё работает'}</span>
      </div>
      <ul className="system-list small">
        <li>Очередь анализа: {s.queue.queued} ждут{s.queue.queued > 0 && `, самая старая ${dur(s.queue.oldest_queued_seconds)}`}, {s.queue.running} в работе</li>
        <li>Резюме с ошибкой анализа: {s.candidates.error}{s.queue.failed_24h > 0 && `, сбоев задач за сутки: ${s.queue.failed_24h}`}</li>
        <li>ИИ за сутки: {s.ai_24h.calls} {plural(s.ai_24h.calls, 'вызов', 'вызова', 'вызовов')}, {(s.ai_24h.tokens_in + s.ai_24h.tokens_out).toLocaleString('ru-RU')} токенов, {s.ai_24h.cost.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽
          {(events.retry || events.fallback || errors) ? ` · с запуска: повторов ${events.retry ?? 0}, резерв ${events.fallback ?? 0}, ошибок ${errors}` : ''}</li>
        {s.providers.map((p) => (
          <li key={p.name}>{p.name}: <span className={p.status === 'ok' ? 'tag-good-fg' : p.status === 'down' ? 'tag-bad-fg' : 'muted'}>
            {p.status === 'ok' ? 'отвечает' : p.status === 'down' ? `недоступен${p.error ? ` — ${p.error}` : ''}` : 'не проверялся'}</span></li>
        ))}
      </ul>
      <p className="muted small" style={{ margin: 0 }}>
        Версия {s.version} · {s.mode === 'local' ? 'на этом компьютере' : 'сервер'} · база {s.database === 'postgresql' ? 'PostgreSQL' : 'SQLite'} · работает {dur(s.uptime_seconds)}
        {s.mode === 'server' && (s.metrics_enabled ? ' · метрики Prometheus включены' : ' · метрики Prometheus: задайте HRA_METRICS_TOKEN')}
      </p>
    </section>
  )
}

// Перенос данных с этого компьютера на сервер: вход владельцем сервера, отправка порциями, прогресс.
function TransferDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('https://')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [p, setP] = useState<TransferProgress | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { api.transferStatus().then(setP).catch(() => {}) }, [])
  useEffect(() => {
    if (p?.state !== 'running') return
    const t = setTimeout(() => api.transferStatus().then(setP).catch(() => {}), 1000)
    return () => clearTimeout(t)
  }, [p])
  const start = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try { setP(await api.startTransfer({ server_url: url.trim(), email: email.trim(), password })); setPassword('') } catch (err) { setError((err as Error).message) }
  }
  const running = p?.state === 'running'
  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="tr-title">
      <div className="wizard-card">
        <header className="wizard-head">
          <h1 id="tr-title">Перенести данные на сервер</h1>
          <button className="btn-link" onClick={onClose}>{running ? 'Свернуть' : 'Закрыть'}</button>
        </header>
        <div className="wizard-body stack">
          <p className="muted small" style={{ margin: 0 }}>Программа войдёт на сервер вашей учётной записью владельца и отправит туда вакансии, требования, резюме, отчёты и решения. Данные на этом компьютере останутся. Ключи ИИ и расходы не переносятся: на сервере свои настройки. Если связь прервётся, запустите перенос ещё раз — он продолжит с того же места.</p>
          <form className="stack-s" onSubmit={start}>
            <label className="field">Адрес сервера
              <input required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hr.company.ru" disabled={running} />
            </label>
            <label className="field">Email владельца на сервере
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" disabled={running} />
            </label>
            <label className="field">Пароль
              <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" disabled={running} />
            </label>
            <div><button className="btn primary" disabled={running}>{running ? 'Переношу…' : p?.state === 'done' ? 'Перенести ещё раз' : 'Перенести'}</button></div>
          </form>
          {p && p.state !== 'idle' && (
            <div className={p.state === 'error' ? 'error-box' : p.state === 'done' ? 'ok-box' : 'notice n-info'} role="status">
              {p.state === 'running' && <>Переношу на {p.server}: вакансий {p.vacancies} из {p.vacancies_total}, резюме {p.candidates} из {p.candidates_total}…</>}
              {p.state === 'done' && <>Готово: на {p.server} перенесено вакансий {p.vacancies}, резюме {p.candidates}{p.skipped ? ` (из них ${p.skipped} уже были на сервере)` : ''}. Теперь переключите программу на сервер: «Настройки → Программа → Режим работы».
                {isDesktop() && <div style={{ marginTop: 8 }}><button className="btn" onClick={openDesktopSettings}>Открыть настройки программы</button></div>}</>}
              {p.state === 'error' && <>Перенос остановлен: {p.error}</>}
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  )
}

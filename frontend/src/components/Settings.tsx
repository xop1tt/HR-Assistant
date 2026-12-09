import { useEffect, useState } from 'react'
import { api } from '../api'
import { plural } from '../ui'
import type { SystemStatus, User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'
import { isDesktop, openDesktopSettings } from '../desktop'

// Общая точка входа в настройки: программа (обновления, подключение к серверу), ИИ, сотрудники.
export function SettingsPage({ user, go, onChangePassword, onClose }: {
  user: User; go: (r: Route) => void; onChangePassword: () => void; onClose: () => void
}) {
  const admin = user.role === 'admin'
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

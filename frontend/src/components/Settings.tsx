import { useEffect, useState } from 'react'
import { api } from '../api'
import { plural } from '../ui'
import type { SystemStatus, TransferProgress, User } from '../types'
import type { Route, SettingsSection } from '../router'
import { Icon, type IconName } from './Icon'
import { isDesktop, openDesktopSettings } from '../desktop'
import { Sheet, SheetMode, useConfirm } from './Overlay'
import { AppearanceSettings } from './Appearance'
import { AISettings } from './AISettings'
import { Users } from './Users'
import { OrgView } from './Admin'
import { SecuritySettings } from './Security'
import { SourcesSettings } from './ResumeSources'

// Настройки страницей: слева разделы, справа содержимое выбранного раздела.
// Разделы для организации видит только владелец; в режиме «на этом компьютере» нет пользователей.
type Sec = { id: SettingsSection; label: string; icon: IconName; group: 'me' | 'org' }

export function sectionsFor(user: User): Sec[] {
  const admin = user.role === 'admin'
  const all: (Sec | false | undefined)[] = [
    { id: 'appearance', label: 'Внешний вид', icon: 'palette', group: 'me' },
    !user.local_mode && { id: 'account', label: 'Учётная запись', icon: 'user', group: 'me' },
    isDesktop() && { id: 'app', label: 'Программа', icon: 'monitor', group: 'me' },
    admin && { id: 'ai', label: 'ИИ и расходы', icon: 'chip', group: 'org' },
    admin && { id: 'sources', label: 'Площадки с резюме', icon: 'search', group: 'org' },
    admin && !user.local_mode && { id: 'users', label: 'Пользователи', icon: 'org', group: 'org' },
    admin && !user.local_mode && { id: 'security', label: 'Безопасность', icon: 'lock', group: 'org' },
    admin && { id: 'data', label: 'Журнал и хранение резюме', icon: 'shield', group: 'org' },
    admin && user.local_mode && { id: 'transfer', label: 'Перенос на сервер', icon: 'server', group: 'org' },
    admin && { id: 'system', label: 'Состояние системы', icon: 'pulse', group: 'org' },
  ]
  return all.filter(Boolean) as Sec[]
}

export function SettingsPage({ user, section, go, onChangePassword, onSignedOut }: {
  user: User; section?: SettingsSection; go: (r: Route) => void; onChangePassword: () => void; onSignedOut: () => void
}) {
  const secs = sectionsFor(user)
  const cur = secs.find((x) => x.id === section) ?? secs[0]
  const back = () => go({ page: 'settings', section: 'appearance' })
  const link = (x: Sec) => (
    <button key={x.id} className={x.id === cur.id ? 'rail-link on' : 'rail-link'} aria-current={x.id === cur.id ? 'page' : undefined}
      onClick={() => go({ page: 'settings', section: x.id })}><Icon name={x.icon} /><span className="label">{x.label}</span></button>
  )
  return (
    <div className="settings-layout">
      <nav className="subnav" aria-label="Разделы настроек">
        <div className="rail-sec">Для вас</div>
        {secs.filter((x) => x.group === 'me').map(link)}
        {secs.some((x) => x.group === 'org') && <div className="rail-sec">Для организации</div>}
        {secs.filter((x) => x.group === 'org').map(link)}
      </nav>
      <div className="settings-content">
        <SheetMode.Provider value="page">
          {cur.id === 'appearance' && <Sheet title="Внешний вид" onClose={back}><AppearanceSettings /></Sheet>}
          {cur.id === 'account' && <AccountSection user={user} onChangePassword={onChangePassword} onSignedOut={onSignedOut} />}
          {cur.id === 'app' && <Sheet title="Программа" onClose={back}>
            <div className="set-block">
              <p style={{ margin: 0 }}>Обновления, канал stable или beta, режим работы: на этом компьютере или с сервером компании.</p>
              <div><button className="btn" onClick={openDesktopSettings}><Icon name="gear" />Открыть настройки программы</button></div>
            </div>
          </Sheet>}
          {cur.id === 'ai' && <AISettings onClose={back} />}
          {cur.id === 'sources' && <SourcesSettings onClose={back} />}
          {cur.id === 'users' && <Users me={user} onClose={back} />}
          {cur.id === 'security' && <SecuritySettings onClose={back} />}
          {cur.id === 'data' && <Sheet title="Журнал и хранение резюме" onClose={back}><OrgView /></Sheet>}
          {cur.id === 'transfer' && <TransferDialog onClose={back} />}
          {cur.id === 'system' && <Sheet title="Состояние системы" onClose={back}><div className="set-block"><SystemCard /></div></Sheet>}
        </SheetMode.Provider>
      </div>
    </div>
  )
}

function AccountSection({ user, onChangePassword, onSignedOut }: { user: User; onChangePassword: () => void; onSignedOut: () => void }) {
  const ask = useConfirm()
  const [error, setError] = useState('')
  const everywhere = async () => {
    if (!await ask({ title: 'Выйти на всех устройствах?', ok: 'Выйти везде', danger: true,
      text: 'Закроются все входы под вашей учётной записью, включая этот. На каждом устройстве нужно будет войти заново.' })) return
    try { await api.logoutAll(); onSignedOut() } catch (e) { setError((e as Error).message) }
  }
  return (
    <Sheet title="Учётная запись" onClose={() => {}}>
      <div className="set-block">
        <dl className="kv">
          <dt>Имя</dt><dd>{user.name || '—'}</dd>
          <dt>Email</dt><dd>{user.email}</dd>
          <dt>Организация</dt><dd>{user.organization_name}</dd>
          <dt>Роль</dt><dd>{user.role === 'admin' ? 'Владелец' : 'Рекрутер'}</dd>
        </dl>
        <div className="row">
          <button className="btn" onClick={onChangePassword}><Icon name="lock" />Сменить пароль</button>
          <button className="btn" onClick={everywhere}><Icon name="logout" />Выйти на всех устройствах</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>Если вы входили с чужого компьютера или потеряли ноутбук, выйдите на всех устройствах и смените пароль.</p>
        {error && <p className="error-box" role="alert">{error}</p>}
      </div>
    </Sheet>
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
  if (!s) return <p className="muted" style={{ margin: 0 }}>Загрузка…</p>
  const events = Object.values(s.router).reduce((a, x) => {
    Object.entries(x).forEach(([k, v]) => { a[k] = (a[k] ?? 0) + v })
    return a
  }, {} as Record<string, number>)
  const errors = Object.entries(events).filter(([k]) => k.startsWith('error_')).reduce((a, [, v]) => a + v, 0)
  const warn = s.queue.failed_24h > 0 || s.candidates.error > 0 || s.queue.oldest_queued_seconds > 600 || s.providers.some((p) => p.status === 'down')
  return (
    <section className="stack-s" aria-label="Состояние системы">
      <div className="row between">
        <h2>Сводка</h2>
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
    <Sheet title="Перенести данные на сервер" onClose={onClose} closeLabel={running ? 'Свернуть' : 'Закрыть'}>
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
              {p.state === 'done' && <>Готово: на {p.server} перенесено вакансий {p.vacancies}, резюме {p.candidates}{p.skipped ? ` (из них ${p.skipped} уже были на сервере)` : ''}. Теперь переключите программу на сервер: «Настройки → Программа → Открыть настройки программы → Режим работы».
                {isDesktop() && <div style={{ marginTop: 8 }}><button className="btn" onClick={openDesktopSettings}>Открыть настройки программы</button></div>}</>}
              {p.state === 'error' && <>Перенос остановлен: {p.error}</>}
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )
}

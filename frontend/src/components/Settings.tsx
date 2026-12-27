import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { plural } from '../ui'
import type { SystemStatus, TransferProgress, User } from '../types'
import type { Route, SettingsSection } from '../router'
import { Icon, type IconName } from './Icon'
import { desktopCommand, isDesktop, lockedOf, MANAGED_HINT, useDesktop, type Channel } from '../desktop'
import { Sheet, SheetMode, useConfirm, useDialogFocus } from './Overlay'
import { AppearanceSettings } from './Appearance'
import { AISettings } from './AISettings'
import { Users } from './Users'
import { OrgView } from './Admin'
import { SecuritySettings } from './Security'
import { SourcesSettings } from './ResumeSources'
import { SOURCE_LINK } from './TopBar'
import { AccountSettings } from './Account'
import { SetGroup, SetRow, Toggle } from './SettingsUI'

// Настройки — окно поверх рабочего места с затемнённым фоном, как в Customers: слева разделы по категориям,
// справа выбранный раздел с заголовком и кнопкой закрытия. Разделы для организации видит только владелец;
// в режиме «на этом компьютере» нет пользователей. В настольной программе обновления есть у всех.
type Group = 'me' | 'app' | 'org' | 'ai' | 'resumes' | 'support'
type Sec = { id: SettingsSection; label: string; icon: IconName; group: Group }

export function sectionsFor(user: User): Sec[] {
  const admin = user.role === 'admin'
  const all: (Sec | false | undefined)[] = [
    { id: 'account', label: 'Учётная запись', icon: 'user', group: 'me' },
    { id: 'appearance', label: 'Внешний вид', icon: 'palette', group: 'app' },
    isDesktop() && { id: 'app', label: 'Программа', icon: 'monitor', group: 'app' },
    !admin && isDesktop() && { id: 'system', label: 'Обновления', icon: 'pulse', group: 'app' },
    admin && !user.local_mode && { id: 'users', label: 'Пользователи', icon: 'org', group: 'org' },
    admin && !user.local_mode && { id: 'security', label: 'Безопасность', icon: 'lock', group: 'org' },
    admin && { id: 'ai', label: 'ИИ и расходы', icon: 'chip', group: 'ai' },
    admin && { id: 'sources', label: 'Площадки с резюме', icon: 'search', group: 'resumes' },
    admin && { id: 'data', label: 'Журнал и хранение резюме', icon: 'shield', group: 'resumes' },
    admin && user.local_mode && { id: 'transfer', label: 'Перенос на сервер', icon: 'server', group: 'resumes' },
    admin && { id: 'system', label: 'Состояние системы', icon: 'pulse', group: 'support' },
    { id: 'about', label: 'О программе', icon: 'code', group: 'support' },
  ]
  return all.filter(Boolean) as Sec[]
}

const GROUPS: { id: Group; title: string }[] = [
  { id: 'me', title: 'Личное' },
  { id: 'app', title: 'Приложение' },
  { id: 'org', title: 'Организация' },
  { id: 'ai', title: 'ИИ' },
  { id: 'resumes', title: 'Резюме' },
  { id: 'support', title: 'Поддержка' },
]

export function SettingsModal({ user, section, go, onClose, onChangePassword, onSignedOut, onUser }: {
  user: User; section?: SettingsSection; go: (r: Route) => void; onClose: () => void
  onChangePassword: () => void; onSignedOut: () => void; onUser: (u: User) => void
}) {
  const secs = sectionsFor(user)
  const cur = secs.find((x) => x.id === section) ?? secs[0]
  const ref = useRef<HTMLDivElement>(null)
  const desktop = useDesktop()
  useDialogFocus(ref, onClose)
  const open = (id: SettingsSection) => go({ page: 'settings', section: id })
  return (
    <div className="settings-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="settings-card" role="dialog" aria-modal="true" aria-label="Настройки">
        <nav className="settings-nav" aria-label="Разделы настроек">
          <div className="settings-title">Настройки</div>
          {GROUPS.map((g) => {
            const items = secs.filter((x) => x.group === g.id)
            if (!items.length) return null
            return (
              <div key={g.id} className="settings-cat">
                <div className="nav-title">{g.id === 'resumes' && user.local_mode ? 'Резюме и данные' : g.title}</div>
                {items.map((x) => (
                  <button key={x.id} className={x.id === cur.id ? 'nav-item on' : 'nav-item'} aria-current={x.id === cur.id ? 'page' : undefined}
                    onClick={() => open(x.id)}><Icon name={x.icon} /><span className="label">{x.label}</span></button>
                ))}
              </div>
            )
          })}
          {desktop?.app_version && <div className="settings-version" aria-label="Версия программы">v{desktop.app_version.replace(/^v/i, '')}</div>}
        </nav>
        <div className="settings-main">
          <button className="icon-btn settings-close" aria-label="Закрыть настройки" title="Закрыть (Esc)" onClick={onClose}><Icon name="x" /></button>
          <div className="settings-content" key={cur.id} tabIndex={-1} data-autofocus>
            <SheetMode.Provider value="page">
              {cur.id === 'appearance' && <Sheet title="Внешний вид" onClose={onClose}><AppearanceSettings /></Sheet>}
              {cur.id === 'account' && <AccountSection user={user} onUser={onUser} onChangePassword={onChangePassword} onSignedOut={onSignedOut} />}
              {cur.id === 'app' && <Sheet title="Программа" onClose={onClose}><ProgramSection onUpdates={() => open('system')} /></Sheet>}
              {cur.id === 'ai' && <AISettings onClose={onClose} />}
              {cur.id === 'sources' && <SourcesSettings onClose={onClose} />}
              {cur.id === 'users' && <Users me={user} onClose={onClose} />}
              {cur.id === 'security' && <SecuritySettings onClose={onClose} />}
              {cur.id === 'data' && <Sheet title="Журнал и хранение резюме" onClose={onClose}><OrgView /></Sheet>}
              {cur.id === 'transfer' && <TransferDialog onClose={onClose} onProgram={() => open('app')} />}
              {cur.id === 'about' && <Sheet title="О программе" onClose={onClose}><AboutSection /></Sheet>}
              {cur.id === 'system' && <Sheet title={cur.label} onClose={onClose}>
                {isDesktop() && <UpdatesBlock />}
                <ConnectionWarning user={user} />
                {user.role === 'admin' && <SystemCard />}
              </Sheet>}
            </SheetMode.Provider>
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------- Программа: режим работы ----------
// Настройки самой настольной программы. Команды уходят программе через desktopCommand.
function ProgramSection({ onUpdates }: { onUpdates: () => void }) {
  const s = useDesktop()
  const [wantServer, setWantServer] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (s) setUrl((u) => u || s.settings.server_url) }, [s])
  if (!s) return <p className="muted" style={{ margin: 0 }}>Загрузка…</p>
  const server = s.mode === 'server' || wantServer
  const run = async (params: Record<string, string>) => {
    setBusy(true); setError('')
    const err = await desktopCommand('save', params)
    setBusy(false)
    if (err) setError(err)
  }
  const choose = (m: 'local' | 'server') => {
    if (m === 'server') { setWantServer(true); return }
    setWantServer(false)
    if (s.mode !== 'local') run({ server_url: '' })
  }
  const urlLocked = lockedOf(s).server_url
  const locked = busy || s.connecting || urlLocked
  return <>
    <SetGroup title="Режим работы" note="При смене режима программа откроет рабочее место заново. Данные на этом компьютере сохраняются.">
      {s.managed && <SetRow title="Настройки администратора" hint="Часть настроек программы задаёт администратор компании: их нельзя изменить здесь." />}
      <SetRow title="Где хранятся данные" hint="На этом компьютере — для одного рекрутера; сервер компании — общие вакансии, кандидаты и журнал действий." stack>
        <div className="mode-pick" role="radiogroup" aria-label="Режим работы">
          <label className={!server ? 'mode-opt on' : 'mode-opt'} title={urlLocked ? MANAGED_HINT : undefined}>
            <input type="radio" name="mode" checked={!server} disabled={locked || !s.local_available} onChange={() => choose('local')} />
            <span><b>На этом компьютере</b><span className="muted small">Данные хранятся здесь, вход по своему логину и паролю. Подходит для одного рекрутера.</span></span>
          </label>
          <label className={server ? 'mode-opt on' : 'mode-opt'} title={urlLocked ? MANAGED_HINT : undefined}>
            <input type="radio" name="mode" checked={server} disabled={locked} onChange={() => choose('server')} />
            <span><b>Сервер компании</b><span className="muted small">Общие вакансии и кандидаты, вход по учётной записи, журнал действий.</span></span>
          </label>
        </div>
        {!s.local_available && <p className="notice n-warn small" style={{ margin: 0 }}>В этой сборке нет локального движка: работа возможна только с сервером компании.</p>}
      </SetRow>
      {server && <SetRow title="Адрес сервера" hint="Адрес, который дал администратор, например https://hr.company.ru." stack>
        <form className="row" onSubmit={(e) => { e.preventDefault(); run({ server_url: url.trim() }) }}>
          <input type="url" required value={url} placeholder="https://hr.company.ru" aria-label="Адрес сервера" autoComplete="url"
            style={{ flex: 1, minWidth: 240 }} disabled={locked} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn primary" disabled={locked || !url.trim() || (s.mode === 'server' && url.trim() === s.settings.server_url)}>
            {s.connecting ? 'Подключаюсь…' : s.mode === 'server' ? 'Сохранить адрес' : 'Подключиться'}</button>
        </form>
        {s.connecting && <p className="muted small" role="status" style={{ margin: 0 }}>Подключаюсь… Окно откроет рабочее место заново, когда всё будет готово.</p>}
        {s.server_error && <div className="error-box" role="alert">{s.server_error}
          {!s.connecting && <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => desktopCommand('retry')}>Повторить</button></div>}</div>}
      </SetRow>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </SetGroup>
    <SetGroup title="Обновления">
      <SetRow title={`Версия ${s.app_version}`} hint={`Канал ${s.settings.channel === 'beta' ? 'Beta' : 'стабильный'}`}>
        <button className="btn" onClick={onUpdates}>Открыть обновления</button>
      </SetRow>
    </SetGroup>
    {s.log_dir && <SetGroup title="Поддержка">
      <SetRow title="Журналы программы и движка" hint={s.log_dir}>
        <button className="btn" onClick={() => desktopCommand('logs')}>Папка журналов</button>
      </SetRow>
    </SetGroup>}
  </>
}

// ---------- Обновления программы (в «Состоянии системы») ----------
function UpdatesBlock() {
  const s = useDesktop()
  const ask = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!s) return <section className="set-block"><h2>Обновления программы</h2><p className="muted" style={{ margin: 0 }}>Загрузка…</p></section>
  const cmd = async (c: 'save' | 'check' | 'install', params: Record<string, string | boolean> = {}) => {
    setBusy(true); setError('')
    const err = await desktopCommand(c, params)
    setBusy(false)
    if (err) setError(err)
  }
  const setChannel = async (ch: Channel) => {
    if (ch === s.settings.channel) return
    if (ch === 'beta' && !await ask({ title: 'Перейти на канал Beta?', ok: 'Перейти на Beta',
      text: 'Программа будет получать предварительные версии (pre-release), в них возможны ошибки. Вернуться на стабильный канал можно в любой момент: стабильная версия придёт, когда станет новее установленной.' })) return
    cmd('save', { channel: ch })
  }
  const lk = lockedOf(s)
  // Программу поставил администратор (или выключил обновления политикой): только сообщаем о новой версии.
  const notifyOnly = (s.update_mode ?? 'auto') !== 'auto'
  const silent = !notifyOnly
  const on = s.updates_supported && !busy
  const a = s.available
  const ready = s.phase === 'ready' && !!s.ready_version
  const idle = s.phase === 'idle' || s.phase === 'ready'
  let status = s.last_check ? 'Установлена последняя версия канала.' : 'Ещё не проверялось.'
  if (s.phase === 'checking') status = 'Проверяю канал…'
  else if (s.phase === 'downloading') status = `Скачиваю ${a?.version ?? 'обновление'} и сверяю контрольную сумму…`
  else if (s.phase === 'installing') status = 'Запускаю установку…'
  else if (ready) status = silent && s.settings.auto_install
    ? `Версия ${s.ready_version} скачана и проверена. Она установится, когда вы закроете программу, или установите сейчас.`
    : `Версия ${s.ready_version} скачана, контрольная сумма SHA-256 совпала. Установите, когда удобно.`
  else if (a) status = `Доступна версия ${a.version}${a.version.includes('-') ? ' (Beta)' : ''}.`
  const notes = a?.notes?.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')
  return (
    <section className="set-block" aria-labelledby="upd-h">
      <div className="row between">
        <h2 id="upd-h">Обновления программы</h2>
        <span className="muted small">Установлена версия {s.app_version}</span>
      </div>
      {!s.updates_supported && !lk.updates && <p className="notice n-warn small" style={{ margin: 0 }}>Для этой системы автоматических обновлений нет. Скачайте программу со страницы релизов.</p>}
      {s.update_mode === 'off' && lk.updates && <p className="notice n-info small" style={{ margin: 0 }}>Автоматические обновления выключены администратором компании.</p>}
      {s.update_mode === 'notify' && <p className="notice n-info small" style={{ margin: 0 }}>Программа установлена администратором на этот компьютер: она сообщит о новой версии, а установит её администратор.</p>}
      <div className="mode-pick" role="radiogroup" aria-label="Канал обновлений">
        <label className={s.settings.channel === 'stable' ? 'mode-opt on' : 'mode-opt'} title={lk.channel ? MANAGED_HINT : undefined}>
          <input type="radio" name="channel" checked={s.settings.channel === 'stable'} disabled={!on || lk.channel} onChange={() => setChannel('stable')} />
          <span><b>Стабильный</b><span className="muted small">Проверенные выпуски. Рекомендуем для работы.</span></span>
        </label>
        <label className={s.settings.channel === 'beta' ? 'mode-opt on' : 'mode-opt'} title={lk.channel ? MANAGED_HINT : undefined}>
          <input type="radio" name="channel" checked={s.settings.channel === 'beta'} disabled={!on || lk.channel} onChange={() => setChannel('beta')} />
          <span><b>Beta (pre-release)</b><span className="muted small">Новые возможности раньше, но возможны ошибки.</span></span>
        </label>
      </div>
      {!notifyOnly && <SetRow title="Проверять и скачивать обновления автоматически">
        <Toggle label="Проверять и скачивать обновления автоматически" checked={s.settings.auto_download} disabled={!on || lk.auto_download}
          title={lk.auto_download ? MANAGED_HINT : undefined} onChange={(v) => cmd('save', { auto_download: v })} />
      </SetRow>}
      {silent && <SetRow title="Проверять обновления при запуске"
        hint="Как в Steam и Discord: перед открытием программа проверяет новую версию. Если её нет или нет связи, программа сразу открывается.">
        <Toggle label="Проверять обновления при запуске" checked={s.settings.check_on_start ?? true} disabled={!on}
          onChange={(v) => cmd('save', { check_on_start: v })} />
      </SetRow>}
      {silent && <SetRow title="Устанавливать обновления автоматически"
        hint="Скачанная версия ставится при запуске программы, когда компьютером не пользуются 20 минут, или при закрытии. Программа перезапускается сама.">
        <Toggle label="Устанавливать обновления автоматически" checked={s.settings.auto_install}
          disabled={!on || !s.settings.auto_download || lk.auto_install} title={lk.auto_install ? MANAGED_HINT : undefined}
          onChange={(v) => cmd('save', { auto_install: v })} />
      </SetRow>}
      <div className={ready ? 'ok-box' : 'notice n-info'} role="status">{status}
        {s.phase === 'downloading' && <progress style={{ display: 'block', width: '100%', marginTop: 8 }}
          max={s.total ?? undefined} value={s.total ? s.downloaded : undefined} />}
      </div>
      {notes && <details><summary className="small">Что нового в {a?.version}</summary><pre className="upd-notes">{notes}</pre></details>}
      {(s.error || error) && <p className="error-box" role="alert" style={{ margin: 0 }}>{error || s.error}</p>}
      <div className="row">
        <button className="btn" disabled={!s.updates_supported || !idle || busy} onClick={() => cmd('check')}><Icon name="refresh" />Проверить сейчас</button>
        {s.phase === 'idle' && a && !ready && !notifyOnly && <button className="btn" disabled={busy} onClick={() => cmd('check', { download: true })}><Icon name="download" />Скачать {a.version}</button>}
        {ready && !notifyOnly && <button className="btn primary" disabled={busy} onClick={() => cmd('install')}>{s.install_label || 'Установить'}</button>}
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {s.last_check ? `Последняя проверка: ${new Date(s.last_check * 1000).toLocaleString('ru-RU')}. ` : ''}
        Установщики скачиваются только со страницы релизов проекта на GitHub, перед установкой сверяются размер и SHA-256.
      </p>
    </section>
  )
}

// Вход по паролю на адресе без HTTPS: браузер может не сохранить вход, а пароль идёт по сети открытым текстом.
function ConnectionWarning({ user }: { user: User }) {
  const host = location.hostname
  if (user.local_mode || location.protocol !== 'http:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return null
  return <p className="notice n-warn small" style={{ margin: 0 }}>
    Сервер открыт по http без шифрования: пароли и данные кандидатов передаются по сети открытым текстом.
    Включите HTTPS на сервере (инструкция в DEPLOY.md).
  </p>
}

// ---------- О программе: версия, лицензия, исходный код ----------
function AboutSection() {
  const d = useDesktop()
  return (
    <SetGroup title="AI-ассистент рекрутера">
      {d && <SetRow title="Версия"><span className="srow-value">{d.app_version}</span></SetRow>}
      <SetRow title="Лицензия AGPL-3.0" hint="Исходный код открыт, его можно изучать и изменять. Для использования без условий AGPL есть коммерческая лицензия.">
        <a className="btn" href={SOURCE_LINK} target="_blank" rel="noreferrer"><Icon name="code" />Исходный код на GitHub</a>
      </SetRow>
    </SetGroup>
  )
}

function AccountSection({ user, onUser, onChangePassword, onSignedOut }: {
  user: User; onUser: (u: User) => void; onChangePassword: () => void; onSignedOut: () => void
}) {
  return (
    <Sheet title="Учётная запись" onClose={() => {}}>
      <AccountSettings user={user} onUser={onUser} onChangePassword={onChangePassword} onSignedOut={onSignedOut} />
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
  const n = (v: number) => v.toLocaleString('ru-RU')
  return (
    <SetGroup title="Сводка" note={<>Версия {s.version} · {s.mode === 'local' ? 'на этом компьютере' : 'сервер'} · база {s.database === 'postgresql' ? 'PostgreSQL' : 'SQLite'} · работает {dur(s.uptime_seconds)}
      {s.mode === 'server' && (s.metrics_enabled ? ' · метрики Prometheus включены' : ' · метрики Prometheus: задайте HRA_METRICS_TOKEN')}</>}>
      <SetRow title="Общее состояние"><span className={`sys-state ${warn ? 'tag-bad-fg' : 'tag-good-fg'}`}>{warn ? 'есть что проверить' : 'всё работает'}</span></SetRow>
      <SetRow title="Очередь анализа" hint={s.queue.queued > 0 ? `Самая старая задача ждёт ${dur(s.queue.oldest_queued_seconds)}` : undefined}>
        <span className="srow-value">{n(s.queue.queued)} ждут, {n(s.queue.running)} в работе</span>
      </SetRow>
      <SetRow title="Резюме с ошибкой анализа" hint={s.queue.failed_24h > 0 ? `Сбоев задач за сутки: ${s.queue.failed_24h}` : undefined}>
        <span className="srow-value">{n(s.candidates.error)}</span>
      </SetRow>
      <SetRow title="ИИ за сутки" hint={(events.retry || events.fallback || errors) ? `С запуска: повторов ${events.retry ?? 0}, резерв ${events.fallback ?? 0}, ошибок ${errors}` : undefined}>
        <span className="srow-value">{n(s.ai_24h.calls)} {plural(s.ai_24h.calls, 'вызов', 'вызова', 'вызовов')}, {n(s.ai_24h.tokens_in + s.ai_24h.tokens_out)} токенов, {s.ai_24h.cost.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽</span>
      </SetRow>
      {s.providers.map((p) => (
        <SetRow key={p.name} title={p.name} hint={p.status === 'down' && p.error ? p.error : undefined}>
          <span className={p.status === 'ok' ? 'tag-good-fg' : p.status === 'down' ? 'tag-bad-fg' : 'muted'}>
            {p.status === 'ok' ? 'отвечает' : p.status === 'down' ? 'недоступен' : 'не проверялся'}</span>
        </SetRow>
      ))}
    </SetGroup>
  )
}

// Перенос данных с этого компьютера на сервер: вход владельцем сервера, отправка порциями, прогресс.
function TransferDialog({ onClose, onProgram }: { onClose: () => void; onProgram: () => void }) {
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
              {p.state === 'done' && <>Готово: на {p.server} перенесено вакансий {p.vacancies}, резюме {p.candidates}{p.skipped ? ` (из них ${p.skipped} уже были на сервере)` : ''}. Теперь переключите программу на сервер: «Настройки → Программа → Режим работы».
                {isDesktop() && <div style={{ marginTop: 8 }}><button className="btn" onClick={onProgram}>Открыть «Программа»</button></div>}</>}
              {p.state === 'error' && <>Перенос остановлен: {p.error}</>}
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )
}

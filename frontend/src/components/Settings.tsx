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

// Настройки — окно поверх рабочего места с затемнённым фоном: слева разделы, справа выбранный раздел.
// Разделы для организации видит только владелец; в режиме «на этом компьютере» нет пользователей.
// В настольной программе «Состояние системы» есть у всех: там обновления программы.
type Sec = { id: SettingsSection; label: string; icon: IconName; group: 'me' | 'org' | 'about' }

export function sectionsFor(user: User): Sec[] {
  const admin = user.role === 'admin'
  const all: (Sec | false | undefined)[] = [
    { id: 'appearance', label: 'Внешний вид', icon: 'palette', group: 'me' },
    !user.local_mode && { id: 'account', label: 'Учётная запись', icon: 'user', group: 'me' },
    isDesktop() && { id: 'app', label: 'Программа', icon: 'monitor', group: 'me' },
    !admin && isDesktop() && { id: 'system', label: 'Обновления', icon: 'pulse', group: 'me' },
    admin && { id: 'ai', label: 'ИИ и расходы', icon: 'chip', group: 'org' },
    admin && { id: 'sources', label: 'Площадки с резюме', icon: 'search', group: 'org' },
    admin && !user.local_mode && { id: 'users', label: 'Пользователи', icon: 'org', group: 'org' },
    admin && !user.local_mode && { id: 'security', label: 'Безопасность', icon: 'lock', group: 'org' },
    admin && { id: 'data', label: 'Журнал и хранение резюме', icon: 'shield', group: 'org' },
    admin && user.local_mode && { id: 'transfer', label: 'Перенос на сервер', icon: 'server', group: 'org' },
    admin && { id: 'system', label: 'Состояние системы', icon: 'pulse', group: 'org' },
    { id: 'about', label: 'О программе', icon: 'code', group: 'about' },
  ]
  return all.filter(Boolean) as Sec[]
}

export function SettingsModal({ user, section, go, onClose, onChangePassword, onSignedOut }: {
  user: User; section?: SettingsSection; go: (r: Route) => void; onClose: () => void
  onChangePassword: () => void; onSignedOut: () => void
}) {
  const secs = sectionsFor(user)
  const cur = secs.find((x) => x.id === section) ?? secs[0]
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref, onClose)
  const open = (id: SettingsSection) => go({ page: 'settings', section: id })
  const link = (x: Sec) => (
    <button key={x.id} className={x.id === cur.id ? 'rail-link on' : 'rail-link'} aria-current={x.id === cur.id ? 'page' : undefined}
      onClick={() => open(x.id)}><Icon name={x.icon} /><span className="label">{x.label}</span></button>
  )
  return (
    <div className="settings-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="settings-card" role="dialog" aria-modal="true" aria-label="Настройки">
        <nav className="subnav" aria-label="Разделы настроек">
          <div className="settings-title">Настройки</div>
          <div className="rail-sec">Для вас</div>
          {secs.filter((x) => x.group === 'me').map(link)}
          {secs.some((x) => x.group === 'org') && <div className="rail-sec">{user.local_mode ? 'Программа и данные' : 'Для организации'}</div>}
          {secs.filter((x) => x.group === 'org').map(link)}
          <div className="rail-sec" aria-hidden="true" />
          {secs.filter((x) => x.group === 'about').map(link)}
        </nav>
        <div className="settings-content" key={cur.id} tabIndex={-1} data-autofocus>
          <button className="icon-btn settings-close" aria-label="Закрыть настройки" title="Закрыть (Esc)" onClick={onClose}><Icon name="x" /></button>
          <SheetMode.Provider value="page">
            {cur.id === 'appearance' && <Sheet title="Внешний вид" onClose={onClose}><AppearanceSettings /></Sheet>}
            {cur.id === 'account' && <AccountSection user={user} onChangePassword={onChangePassword} onSignedOut={onSignedOut} />}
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
              {user.role === 'admin' && <div className="set-block"><SystemCard /></div>}
            </Sheet>}
          </SheetMode.Provider>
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
    <section className="set-block" aria-labelledby="mode-h">
      <h2 id="mode-h">Режим работы</h2>
      {s.managed && <p className="muted small" style={{ margin: 0 }}>Часть настроек программы задаёт администратор компании: их нельзя изменить здесь.</p>}
      <div className="mode-pick" role="radiogroup" aria-labelledby="mode-h">
        <label className={!server ? 'mode-opt on' : 'mode-opt'} title={urlLocked ? MANAGED_HINT : undefined}>
          <input type="radio" name="mode" checked={!server} disabled={locked || !s.local_available} onChange={() => choose('local')} />
          <span><b>На этом компьютере</b><span className="muted small">Данные хранятся здесь, вход не нужен. Подходит для одного рекрутера.</span></span>
        </label>
        <label className={server ? 'mode-opt on' : 'mode-opt'} title={urlLocked ? MANAGED_HINT : undefined}>
          <input type="radio" name="mode" checked={server} disabled={locked} onChange={() => choose('server')} />
          <span><b>Сервер компании</b><span className="muted small">Общие вакансии и кандидаты, вход по учётной записи, журнал действий.</span></span>
        </label>
      </div>
      {!s.local_available && <p className="notice n-warn small" style={{ margin: 0 }}>В этой сборке нет локального движка: работа возможна только с сервером компании.</p>}
      {server && <form className="row" onSubmit={(e) => { e.preventDefault(); run({ server_url: url.trim() }) }}>
        <input type="url" required value={url} placeholder="https://hr.company.ru" aria-label="Адрес сервера" autoComplete="url"
          style={{ flex: 1, minWidth: 240 }} disabled={locked} onChange={(e) => setUrl(e.target.value)} />
        <button className="btn primary" disabled={locked || !url.trim() || (s.mode === 'server' && url.trim() === s.settings.server_url)}>
          {s.connecting ? 'Подключаюсь…' : s.mode === 'server' ? 'Сохранить адрес' : 'Подключиться'}</button>
      </form>}
      {s.connecting && <p className="muted small" role="status" style={{ margin: 0 }}>Подключаюсь… Окно откроет рабочее место заново, когда всё будет готово.</p>}
      {s.server_error && <div className="error-box" role="alert">{s.server_error}
        {!s.connecting && <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => desktopCommand('retry')}>Повторить</button></div>}</div>}
      {error && <p className="error-box" role="alert">{error}</p>}
      <p className="muted small" style={{ margin: 0 }}>При смене режима программа откроет рабочее место заново. Данные на этом компьютере сохраняются.</p>
    </section>
    <section className="set-block">
      <div className="row between">
        <div><h2>Обновления</h2><span className="muted small">Версия {s.app_version} · канал {s.settings.channel === 'beta' ? 'Beta' : 'стабильный'}</span></div>
        <button className="btn" onClick={onUpdates}>Открыть обновления</button>
      </div>
    </section>
    {s.log_dir && <section className="set-block">
      <div className="row between">
        <div><h2>Поддержка</h2><span className="muted small">Журналы программы и движка: {s.log_dir}</span></div>
        <button className="btn" onClick={() => desktopCommand('logs')}>Папка журналов</button>
      </div>
    </section>}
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
      {!notifyOnly && <label className="check" title={lk.auto_download ? MANAGED_HINT : undefined}>
        <input type="checkbox" checked={s.settings.auto_download} disabled={!on || lk.auto_download} onChange={(e) => cmd('save', { auto_download: e.target.checked })} />
        Проверять и скачивать обновления автоматически
      </label>}
      {silent && <label className="check" title={lk.auto_install ? MANAGED_HINT : undefined}>
        <input type="checkbox" checked={s.settings.auto_install} disabled={!on || !s.settings.auto_download || lk.auto_install}
          onChange={(e) => cmd('save', { auto_install: e.target.checked })} />
        Устанавливать скачанное обновление, когда программа закрывается
      </label>}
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
    <section className="set-block">
      <h2>AI-ассистент рекрутера</h2>
      {d && <p style={{ margin: 0 }}>Версия {d.app_version}</p>}
      <p className="muted small" style={{ margin: 0 }}>
        Программа распространяется по лицензии AGPL-3.0: исходный код открыт, его можно изучать и изменять.
        Для использования без условий AGPL есть коммерческая лицензия.
      </p>
      <div className="row"><a className="btn" href={SOURCE_LINK} target="_blank" rel="noreferrer"><Icon name="code" />Исходный код на GitHub</a></div>
    </section>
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

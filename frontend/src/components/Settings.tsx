import { LOCALE, tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { Fragment, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { TransferProgress, User } from '../types'
import type { Route, SettingsSection } from '../router'
import { Icon, type IconName } from './Icon'
import { desktopCommand, isDesktop, lockedOf, MANAGED_HINT, useDesktop, type Channel, type DesktopSettings } from '../desktop'
import { Sheet, SheetMode, useConfirm, useDialogFocus, useToast } from './Overlay'
import { missing } from '../access'
import { ANSWERS, type AnswerId } from '../helpdesk'
import { TARGETS } from '../helpTargets'
import { spotlight } from '../spotlight'
import { Help } from './Help'
import { AppearanceSettings } from './Appearance'
import { AISettings } from './AISettings'
import { Users } from './Users'
import { OrgView } from './Admin'
import { SecuritySettings } from './Security'
import { SourcesSettings } from './ResumeSources'
import { SOURCE_LINK } from './TopBar'
import { AccountSettings } from './Account'
import { SetGroup, SetRow, Toggle } from './SettingsUI'
import { CrashSettings } from './Crash'
import { UnsavedArea, useUnsaved } from './Unsaved'

// Названия каналов одинаковы везде: здесь, в подсказке, в окне настроек программы (desktop/ui) и в политике Windows.
const CHANNEL_NAME: Record<Channel, string> = { stable: tr('Стабильные'), beta: tr('Beta (предварительные версии)') }

// Настройки — окно поверх рабочего места с затемнённым фоном, как в Customers: слева разделы по категориям,
// справа выбранный раздел с заголовком и кнопкой закрытия. Разделы для организации видит только владелец;
// в режиме «на этом компьютере» нет пользователей. В настольной программе обновления есть у всех.
type Group = 'me' | 'app' | 'org' | 'resumes' | 'support'
// subs — подразделы: раскрываются под разделом, пока он открыт, как в Customers. Первый открывается по умолчанию.
type Sec = { id: SettingsSection; label: string; icon: IconName; group: Group; subs?: { id: SettingsSection; label: string }[] }

export function sectionsFor(user: User): Sec[] {
  const all: Sec[] = [
    { id: 'account', label: tr('Учётная запись'), icon: 'user', group: 'me' },
    { id: 'appearance', label: tr('Внешний вид'), icon: 'palette', group: 'app' },
    { id: 'app', label: tr('Программа'), icon: 'monitor', group: 'app' },
    { id: 'users', label: tr('Пользователи'), icon: 'org', group: 'org' },
    { id: 'security', label: tr('Безопасность'), icon: 'lock', group: 'org' },
    { id: 'ai', label: tr('ИИ'), icon: 'chip', group: 'app',
      subs: [{ id: 'ai', label: tr('Провайдеры и модели') }, { id: 'ai-limits', label: tr('Бюджеты и лимиты') }] },
    { id: 'sources', label: tr('Площадки с резюме'), icon: 'search', group: 'resumes' },
    { id: 'data', label: tr('Журнал и хранение резюме'), icon: 'shield', group: 'resumes' },
    { id: 'transfer', label: tr('Перенос на сервер'), icon: 'server', group: 'resumes' },
    { id: 'help', label: tr('Помощь'), icon: 'help', group: 'support' },
    { id: 'about', label: tr('О программе'), icon: 'code', group: 'support' },
  ]
  return all.filter((x) => !missing(user, x.id))
}

const GROUPS: { id: Group; title: string }[] = [
  { id: 'me', title: tr('Личное') },
  { id: 'app', title: tr('Приложение') },
  { id: 'org', title: tr('Организация') },
  { id: 'resumes', title: tr('Резюме') },
  { id: 'support', title: tr('Поддержка') },
]

export function SettingsModal({ user, section, focus, go, onClose, onChangePassword, onSignedOut, onUser }: {
  user: User; section?: SettingsSection; focus?: string; go: (r: Route, replace?: boolean) => void; onClose: () => void
  onChangePassword: () => void; onSignedOut: () => void; onUser: (u: User) => void
}) {
  const secs = sectionsFor(user)
  const item = secs.find((x) => x.id === section || x.subs?.some((s) => s.id === section)) ?? secs[0]!
  // Открытая страница: подраздел, если они есть, иначе сам раздел.
  const cur = item.subs?.find((x) => x.id === section) ?? item
  const ref = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const desktop = useDesktop()
  useDialogFocus(ref, onClose)
  const open = (id: SettingsSection) => go({ page: 'settings', section: id })
  // Ссылка из «Помощи»: показываем и подсвечиваем настройку, а внизу оставляем путь назад к ответу.
  const toast = useToast()
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState<AnswerId | null>(null)
  const spot = cur.id === section && cur.id !== 'help' ? focus : undefined
  useEffect(() => {
    if (!spot || !content.current) return
    const alt = TARGETS[spot]?.orElse
    return spotlight(content.current, spot, alt?.anchor, () => { if (alt) toast(alt.why, 'info') })
  }, [spot, cur.id, toast])
  return (
    <div className="settings-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} className="settings-card" role="dialog" aria-modal="true" aria-label={tr('Настройки')}>
        <nav className="settings-nav" aria-label={tr('Разделы настроек')}>
          <div className="settings-title">{tr('Настройки')}</div>
          {GROUPS.map((g) => {
            const items = secs.filter((x) => x.group === g.id)
            if (!items.length) return null
            return (
              <div key={g.id} className="settings-cat">
                <div className="nav-title">{g.id === 'resumes' && user.local_mode ? tr('Резюме и данные') : g.title}</div>
                {items.map((x) => (
                  <Fragment key={x.id}>
                    <button className={x.id === item.id ? 'nav-item on' : 'nav-item'} aria-current={x.id === item.id ? 'page' : undefined}
                      aria-expanded={x.subs ? x.id === item.id : undefined}
                      onClick={() => open(x.id)}><Icon name={x.icon} /><span className="label">{x.label}</span></button>
                    {x.subs && x.id === item.id && <div className="settings-subs" role="group" aria-label={tr`Подразделы: ${x.label}`}>
                      {x.subs.map((s) => (
                        <button key={s.id} className={s.id === cur.id ? 'nav-sub on' : 'nav-sub'} aria-current={s.id === cur.id ? 'true' : undefined}
                          onClick={() => open(s.id)}><span className="label">{s.label}</span></button>
                      ))}
                    </div>}
                  </Fragment>
                ))}
              </div>
            )
          })}
          {desktop?.app_version && <div className="settings-version" aria-label={tr('Версия программы')}>v{desktop.app_version.replace(/^v/i, '')}</div>}
        </nav>
        <div className="settings-main">
          <button className="icon-btn settings-close" aria-label={tr('Закрыть настройки')} title={tr('Закрыть (Esc)')} onClick={onClose}><Icon name="x" /></button>
          <UnsavedArea content={content}><div ref={content} className="settings-content" key={cur.id} tabIndex={-1} data-autofocus>
            <SheetMode.Provider value="page">
              {cur.id === 'appearance' && <Sheet title={tr('Внешний вид')} onClose={onClose}><AppearanceSettings /></Sheet>}
              {cur.id === 'account' && <AccountSection user={user} onUser={onUser} onChangePassword={onChangePassword} onSignedOut={onSignedOut} />}
              {cur.id === 'app' && <Sheet title={tr('Программа')} onClose={onClose}><ProgramSection onUpdates={() => open('about')} /></Sheet>}
              {cur.id === 'ai' && <AISettings view="models" onClose={onClose} />}
              {cur.id === 'ai-limits' && <AISettings view="limits" onClose={onClose} />}
              {cur.id === 'sources' && <SourcesSettings onClose={onClose} />}
              {cur.id === 'users' && <Users me={user} onClose={onClose} />}
              {cur.id === 'security' && <SecuritySettings onClose={onClose} />}
              {cur.id === 'data' && <Sheet title={tr('Журнал и хранение резюме')} onClose={onClose}><OrgView /></Sheet>}
              {cur.id === 'transfer' && <TransferDialog onClose={onClose} onProgram={() => open('app')} />}
              {cur.id === 'help' && <Sheet title={tr('Помощь')} onClose={onClose}>
                <Help user={user} focus={section === 'help' ? focus : undefined} go={go} query={query} onQuery={setQuery} onJump={setFrom} />
              </Sheet>}
              {cur.id === 'about' && <Sheet title={tr('О программе')} onClose={onClose}>
                <AboutSection />
                {isDesktop() && <UpdatesBlock />}
                <CrashSettings />
                <ConnectionWarning user={user} />
              </Sheet>}
            </SheetMode.Provider>
          </div></UnsavedArea>
          {spot && from && <div className="help-back"><button className="btn-link" onClick={() => go({ page: 'settings', section: 'help', focus: from })}>
            <Icon name="back" />{tr`К ответу «${ANSWERS[from].q}»`}</button></div>}
        </div>
      </div>
    </div>
  )
}

// ---------- Программа: режим работы ----------
// Настройки самой настольной программы. Команды уходят программе через desktopCommand.
function ProgramSection({ onUpdates }: { onUpdates: () => void }) {
  const s = useDesktop()
  // Черновик: null — не меняли, показываем то, что сохранено в программе.
  const [mode, setMode] = useState<'local' | 'server' | null>(null)
  const [draftUrl, setDraftUrl] = useState<string | null>(null)
  const server = (mode ?? s?.mode) === 'server'
  const url = draftUrl ?? s?.settings.server_url ?? ''
  const reset = () => { setMode(null); setDraftUrl(null) }
  const dirty = !!s && (server ? s.mode !== 'server' || url.trim() !== s.settings.server_url : s.mode !== 'local')
  const saveAll = useUnsaved(dirty, async () => {
    if (server && !url.trim()) throw new Error(tr('Впишите адрес сервера, например https://hr.company.ru.'))
    const err = await desktopCommand('save', { server_url: server ? url.trim() : '' })
    if (err) throw new Error(err)
    reset()
  }, reset)
  if (!s) return <p className="muted" style={{ margin: 0 }}>{tr('Загрузка…')}</p>
  const urlLocked = lockedOf(s).server_url
  const locked = s.connecting || urlLocked
  return <>
    <SetGroup title={tr('Режим работы')}>
      {s.managed && <SetRow title={tr('Настройки администратора')} hint={tr('Часть настроек программы задаёт администратор компании: их нельзя изменить здесь.')} />}
      <SetRow anchor="mode" title={tr('Где хранятся данные')} info={HELP.mode} stack>
        <div className="mode-pick" role="radiogroup" aria-label={tr('Режим работы')}>
          <label className={!server ? 'mode-opt on' : 'mode-opt'} title={urlLocked ? MANAGED_HINT : undefined}>
            <input type="radio" name="mode" checked={!server} disabled={locked || !s.local_available} onChange={() => setMode('local')} />
            <span><b>{tr('На этом компьютере')}</b><span className="muted small">{tr('Для одного рекрутера, данные хранятся здесь.')}</span></span>
          </label>
          <label className={server ? 'mode-opt on' : 'mode-opt'} title={urlLocked ? MANAGED_HINT : undefined}>
            <input type="radio" name="mode" checked={server} disabled={locked} onChange={() => setMode('server')} />
            <span><b>{tr('Сервер компании')}</b><span className="muted small">{tr('Для нескольких рекрутеров с общими вакансиями.')}</span></span>
          </label>
        </div>
        {!s.local_available && <p className="notice n-warn small" style={{ margin: 0 }}>{tr('В этой сборке нет локального движка: работа возможна только с сервером компании.')}</p>}
      </SetRow>
      {server && <SetRow anchor="server-url" title={tr('Адрес сервера')} info={HELP.serverUrl} stack>
        <form className="row" noValidate onSubmit={(e) => { e.preventDefault(); void saveAll() }}>
          <input type="url" required value={url} placeholder="https://hr.company.ru" aria-label={tr('Адрес сервера')} autoComplete="url"
            style={{ flex: 1, minWidth: 240 }} disabled={locked} onChange={(e) => setDraftUrl(e.target.value)} />
        </form>
        {s.connecting && <p className="muted small" role="status" style={{ margin: 0 }}>{tr('Подключаюсь… Окно откроет рабочее место заново, когда всё будет готово.')}</p>}
        {s.server_error && <div className="error-box" role="alert">{s.server_error}
          {!s.connecting && <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => desktopCommand('retry')}>{tr('Повторить')}</button></div>}</div>}
      </SetRow>}
    </SetGroup>
    <SetGroup title={tr('Обновления')}>
      <SetRow title={tr`Версия ${s.app_version}`} hint={tr`Канал обновлений: ${CHANNEL_NAME[s.settings.channel]}`}>
        <button className="btn" onClick={onUpdates}>{tr('Открыть обновления')}</button>
      </SetRow>
    </SetGroup>
    {s.log_dir && <SetGroup title={tr('Поддержка')}>
      <SetRow anchor="logs" title={tr('Журналы программы')} info={HELP.logs} hint={s.log_dir}>
        <button className="btn" onClick={() => desktopCommand('logs')}>{tr('Папка журналов')}</button>
      </SetRow>
    </SetGroup>}
  </>
}

// ---------- Обновления программы (в «О программе») ----------
type UpdateDraft = Partial<Pick<DesktopSettings, 'channel' | 'auto_download' | 'auto_install' | 'check_on_start'>>
function UpdatesBlock() {
  const s = useDesktop()
  const ask = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<UpdateDraft>({})
  const changed = s ? Object.fromEntries(Object.entries(draft).filter(([k, v]) => (s.settings[k as keyof UpdateDraft] ?? true) !== v)) as UpdateDraft : {}
  const dirty = Object.keys(changed).length > 0
  useUnsaved(dirty, async () => {
    const err = await desktopCommand('save', { ...changed })
    if (err) throw new Error(err)
    setDraft({})
  }, () => setDraft({}))
  if (!s) return <section className="set-block"><h2>{tr('Обновления программы')}</h2><p className="muted" style={{ margin: 0 }}>{tr('Загрузка…')}</p></section>
  const v = { ...s.settings, ...draft }
  const set = (patch: UpdateDraft) => setDraft((d) => ({ ...d, ...patch }))
  const cmd = async (c: 'check' | 'install', params: Record<string, string | boolean> = {}) => {
    setBusy(true); setError('')
    const err = await desktopCommand(c, params)
    setBusy(false)
    if (err) setError(err)
  }
  const setChannel = async (ch: Channel) => {
    if (ch === v.channel) return
    if (ch === 'beta' && s.settings.channel !== 'beta' && !await ask({ title: tr('Перейти на канал Beta?'), ok: tr('Перейти на Beta'),
      text: tr('Программа будет получать предварительные версии, в них возможны ошибки. Вернуться на стабильный канал можно в любой момент: стабильная версия придёт, когда станет новее установленной.') })) return
    set({ channel: ch })
  }
  const lk = lockedOf(s)
  // Программу поставил администратор (или выключил обновления политикой): только сообщаем о новой версии.
  const notifyOnly = (s.update_mode ?? 'auto') !== 'auto'
  const silent = !notifyOnly
  const on = s.updates_supported && !busy
  const a = s.available
  const ready = s.phase === 'ready' && !!s.ready_version
  const idle = s.phase === 'idle' || s.phase === 'ready'
  let status = s.last_check ? tr('Установлена последняя версия канала.') : tr('Ещё не проверялось.')
  if (s.phase === 'checking') status = tr('Проверяю канал…')
  else if (s.phase === 'downloading') status = tr`Скачиваю ${a?.version ?? tr('обновление')}…`
  else if (s.phase === 'installing') status = tr('Запускаю установку…')
  else if (ready) status = silent && s.settings.auto_install
    ? tr`Версия ${s.ready_version} скачана и проверена. Она установится, когда вы закроете программу, или установите сейчас.`
    : tr`Версия ${s.ready_version} скачана и проверена. Установите, когда удобно.`
  else if (a) status = tr`Доступна версия ${a.version}${a.version.includes('-') ? ' (Beta)' : ''}.`
  const notes = a?.notes?.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')
  return (
    <section className="set-block" data-set="updates" aria-labelledby="upd-h">
      <div className="row between">
        <h2 id="upd-h">{tr('Обновления программы')}<Info about={tr('Каналы обновлений')} text={HELP.channel} /></h2>
        <span className="muted small">{tr`Установлена версия ${s.app_version}`}</span>
      </div>
      {!s.updates_supported && !lk.updates && <p className="notice n-warn small" style={{ margin: 0 }}>{tr('Для этой системы автоматических обновлений нет. Скачайте программу со страницы релизов.')}</p>}
      {s.update_mode === 'off' && lk.updates && <p className="notice n-info small" style={{ margin: 0 }}>{tr('Автоматические обновления выключены администратором компании.')}</p>}
      {s.update_mode === 'notify' && <p className="notice n-info small" style={{ margin: 0 }}>{tr('Программа установлена администратором на этот компьютер: она сообщит о новой версии, а установит её администратор.')}</p>}
      <div className="mode-pick" role="radiogroup" aria-label={tr('Канал обновлений')}>
        <label className={v.channel === 'stable' ? 'mode-opt on' : 'mode-opt'} title={lk.channel ? MANAGED_HINT : undefined}>
          <input type="radio" name="channel" checked={v.channel === 'stable'} disabled={!on || lk.channel} onChange={() => setChannel('stable')} />
          <span><b>{CHANNEL_NAME.stable}</b><span className="muted small">{tr('Проверенные выпуски. Рекомендуем для работы.')}</span></span>
        </label>
        <label className={v.channel === 'beta' ? 'mode-opt on' : 'mode-opt'} title={lk.channel ? MANAGED_HINT : undefined}>
          <input type="radio" name="channel" checked={v.channel === 'beta'} disabled={!on || lk.channel} onChange={() => setChannel('beta')} />
          <span><b>{CHANNEL_NAME.beta}</b><span className="muted small">{tr('Новые возможности раньше, но возможны ошибки.')}</span></span>
        </label>
      </div>
      {!notifyOnly && <SetRow anchor="auto-download" title={tr('Проверять и скачивать обновления автоматически')} info={HELP.autoDownload}>
        <Toggle label={tr('Проверять и скачивать обновления автоматически')} checked={v.auto_download} disabled={!on || lk.auto_download}
          title={lk.auto_download ? MANAGED_HINT : undefined} onChange={(x) => set({ auto_download: x })} />
      </SetRow>}
      {silent && <SetRow anchor="check-on-start" title={tr('Проверять обновления при запуске')}
        info={HELP.checkOnStart}>
        <Toggle label={tr('Проверять обновления при запуске')} checked={v.check_on_start ?? true} disabled={!on}
          onChange={(x) => set({ check_on_start: x })} />
      </SetRow>}
      {silent && <SetRow anchor="auto-install" title={tr('Устанавливать обновления автоматически')}
        info={HELP.autoInstall}>
        <Toggle label={tr('Устанавливать обновления автоматически')} checked={v.auto_install}
          disabled={!on || !v.auto_download || lk.auto_install} title={lk.auto_install ? MANAGED_HINT : undefined}
          onChange={(x) => set({ auto_install: x })} />
      </SetRow>}
      <div className={ready ? 'ok-box' : 'notice n-info'} role="status">{status}
        {s.phase === 'downloading' && <progress style={{ display: 'block', width: '100%', marginTop: 8 }}
          max={s.total ?? undefined} value={s.total ? s.downloaded : undefined} />}
      </div>
      {notes && <details><summary className="small">{tr`Что нового в ${a?.version}`}</summary><pre className="upd-notes">{notes}</pre></details>}
      {(s.error || error) && <p className="error-box" role="alert" style={{ margin: 0 }}>{error || s.error}</p>}
      <div className="row">
        <button className="btn" disabled={!s.updates_supported || !idle || busy || dirty} onClick={() => cmd('check')}><Icon name="refresh" />{tr('Проверить сейчас')}</button>
        {s.phase === 'idle' && a && !ready && !notifyOnly && <button className="btn" disabled={busy || dirty} onClick={() => cmd('check', { download: true })}><Icon name="download" />{tr`Скачать ${a.version}`}</button>}
        {ready && !notifyOnly && <button className="btn primary" disabled={busy || dirty} onClick={() => cmd('install')}>{s.install_label || tr('Установить')}</button>}
      </div>
      {dirty && <p className="muted small" style={{ margin: 0 }}>{tr('Проверка и установка станут доступны, когда вы сохраните или сбросите изменения.')}</p>}
      <p className="muted small" style={{ margin: 0 }}>
        {s.last_check ? tr`Последняя проверка: ${new Date(s.last_check * 1000).toLocaleString(LOCALE)}. ` : ''}
        <Info about={tr('Откуда берутся обновления')} text={HELP.updateSource} />
      </p>
    </section>
  )
}

// Вход по паролю на адресе без HTTPS: браузер может не сохранить вход, а пароль идёт по сети открытым текстом.
function ConnectionWarning({ user }: { user: User }) {
  const host = location.hostname
  if (user.local_mode || location.protocol !== 'http:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return null
  return <p className="notice n-warn small" style={{ margin: 0 }}>
    {tr('Сервер открыт по http без шифрования: пароли и данные кандидатов передаются по сети открытым текстом. Включите HTTPS на сервере (инструкция в DEPLOY.md).')}
  </p>
}

// ---------- О программе: версия, лицензия, исходный код ----------
function AboutSection() {
  const d = useDesktop()
  return (
    <SetGroup title={tr('AI-ассистент рекрутера')}>
      {d && <SetRow title={tr('Версия')}><span className="srow-value">{d.app_version}</span></SetRow>}
      <SetRow anchor="license" title={tr('Лицензия AGPL-3.0')} hint={tr('Исходный код открыт.')} info={HELP.license}>
        <a className="btn" href={SOURCE_LINK} target="_blank" rel="noreferrer"><Icon name="code" />{tr('Исходный код на GitHub')}</a>
      </SetRow>
    </SetGroup>
  )
}

function AccountSection({ user, onUser, onChangePassword, onSignedOut }: {
  user: User; onUser: (u: User) => void; onChangePassword: () => void; onSignedOut: () => void
}) {
  return (
    <Sheet title={tr('Учётная запись')} onClose={() => {}}>
      <AccountSettings user={user} onUser={onUser} onChangePassword={onChangePassword} onSignedOut={onSignedOut} />
    </Sheet>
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
    <Sheet title={tr('Перенести данные на сервер')} onClose={onClose} closeLabel={running ? tr('Свернуть') : tr('Закрыть')}>
          <p className="muted small" style={{ margin: 0 }}>{tr('Вакансии, резюме, отчёты и решения скопируются на сервер компании, здесь они тоже останутся.')}<Info about={tr('Перенос на сервер')} text={HELP.transfer} /></p>
          <form className="stack-s" data-set="transfer" onSubmit={start}>
            <label className="field">{tr('Адрес сервера')}
              <input required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hr.company.ru" disabled={running} />
            </label>
            <label className="field">{tr('Email владельца на сервере')}
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" disabled={running} />
            </label>
            <label className="field">{tr('Пароль')}
              <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" disabled={running} />
            </label>
            <div><button type="submit" className="btn primary" disabled={running}>{running ? tr('Переношу…') : p?.state === 'done' ? tr('Перенести ещё раз') : tr('Перенести')}</button></div>
          </form>
          {p && p.state !== 'idle' && (
            <div className={p.state === 'error' ? 'error-box' : p.state === 'done' ? 'ok-box' : 'notice n-info'} role="status">
              {p.state === 'running' && <>{tr`Переношу на ${p.server}: вакансий ${p.vacancies} из ${p.vacancies_total}, резюме ${p.candidates} из ${p.candidates_total}…`}</>}
              {p.state === 'done' && <>{tr`Готово: на ${p.server} перенесено вакансий ${p.vacancies}, резюме ${p.candidates}${p.skipped ? tr` (из них ${p.skipped} уже были на сервере)` : ''}. Теперь переключите программу на сервер: «Настройки → Программа → Режим работы».`}
                {isDesktop() && <div style={{ marginTop: 8 }}><button className="btn" onClick={onProgram}>{tr('Открыть «Программа»')}</button></div>}</>}
              {p.state === 'error' && <>{tr`Перенос остановлен: ${p.error}`}</>}
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )
}

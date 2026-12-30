import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { Fragment, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { TransferProgress, User } from '../types'
import type { Route, SettingsSection } from '../router'
import { Icon, type IconName } from './Icon'
import { desktopCommand, isDesktop, lockedOf, MANAGED_HINT, useDesktop, type Channel, type DesktopLocked, type DesktopSettings, type DesktopState } from '../desktop'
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
import { RadioCard, SetGroup, SetRow, Toggle } from './SettingsUI'
import { CrashSettings } from './Crash'
import { UnsavedArea, useUnsaved } from './Unsaved'
import { noop } from '../noop'

// Названия каналов одинаковы везде: здесь, в подсказке, в окне настроек программы (desktop/ui) и в политике Windows.
const CHANNEL_NAME: Record<Channel, string> = { stable: tr('Стабильные'), beta: tr('Beta (предварительные версии)') }

// Настройки — окно поверх рабочего места с затемнённым фоном, как в Customers: слева разделы по категориям,
// справа выбранный раздел с заголовком и кнопкой закрытия. Разделы для организации видит только владелец;
// в режиме «на этом компьютере» нет пользователей. В настольной программе обновления есть у всех.
type Group = 'me' | 'app' | 'org' | 'resumes' | 'support'
// subs — подразделы: раскрываются под разделом, пока он открыт, как в Customers. Первый открывается по умолчанию.
type Sec = { id: SettingsSection; label: string; icon: IconName; group: Group; subs?: { id: SettingsSection; label: string }[] }

// Есть у всех и всегда, поэтому открывается, если просят раздел, которого у человека нет ни одного.
const ABOUT: Sec = { id: 'about', label: tr('О программе'), icon: 'code', group: 'support' }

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
    ABOUT,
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
  const item = secs.find((x) => x.id === section || x.subs?.some((s) => s.id === section)) ?? secs[0] ?? ABOUT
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
    if (!spot || !content.current) return undefined
    const alt = TARGETS[spot]?.orElse
    return spotlight(content.current, spot, alt?.anchor, () => { if (alt) toast(alt.why, 'info') })
  }, [spot, cur.id, toast])
  const page = (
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
  )
  const panel = <div ref={content} className="settings-content" key={cur.id} tabIndex={-1} data-autofocus>{page}</div>
  return (
    <div className="settings-layer" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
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
          <UnsavedArea content={content}>{panel}</UnsavedArea>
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
  const desktop = useDesktop()
  // Черновик: null — не меняли, показываем то, что сохранено в программе.
  const [mode, setMode] = useState<'local' | 'server' | null>(null)
  const [draftUrl, setDraftUrl] = useState<string | null>(null)
  const server = (mode ?? desktop?.mode) === 'server'
  const url = draftUrl ?? desktop?.settings.server_url ?? ''
  const reset = () => { setMode(null); setDraftUrl(null) }
  const dirty = desktop !== null && (server ? desktop.mode !== 'server' || url.trim() !== desktop.settings.server_url : desktop.mode !== 'local')
  const saveAll = useUnsaved(dirty, async () => {
    if (server && !url.trim()) throw new Error(tr('Впишите адрес сервера, например https://hr.company.ru.'))
    const err = await desktopCommand('save', { server_url: server ? url.trim() : '' })
    if (err) throw new Error(err)
    reset()
  }, reset)
  if (!desktop) return <p className="muted" style={{ margin: 0 }}>{tr('Загрузка…')}</p>
  const urlLocked = lockedOf(desktop).server_url
  const locked = desktop.connecting || urlLocked
  return <>
    <SetGroup title={tr('Режим работы')}>
      {desktop.managed && <SetRow title={tr('Настройки администратора')} hint={tr('Часть настроек программы задаёт администратор компании: их нельзя изменить здесь.')} />}
      <SetRow anchor="mode" title={tr('Где хранятся данные')} info={HELP.mode} stack>
        <div className="mode-pick" role="radiogroup" aria-label={tr('Режим работы')}>
          <RadioCard name="mode" title={tr('На этом компьютере')} hint={tr('Для одного рекрутера, данные хранятся здесь.')} tip={urlLocked ? MANAGED_HINT : undefined}
            checked={!server} disabled={locked || !desktop.local_available} onSelect={() => setMode('local')} />
          <RadioCard name="mode" title={tr('Сервер компании')} hint={tr('Для нескольких рекрутеров с общими вакансиями.')} tip={urlLocked ? MANAGED_HINT : undefined}
            checked={server} disabled={locked} onSelect={() => setMode('server')} />
        </div>
        {!desktop.local_available && <p className="notice n-warn small" style={{ margin: 0 }}>{tr('В этой сборке нет локального движка: работа возможна только с сервером компании.')}</p>}
      </SetRow>
      {server && <SetRow anchor="server-url" title={tr('Адрес сервера')} info={HELP.serverUrl} stack>
        <form className="row" noValidate onSubmit={(e) => { e.preventDefault(); inBackground(saveAll()) }}>
          <input type="url" required value={url} placeholder="https://hr.company.ru" aria-label={tr('Адрес сервера')} autoComplete="url"
            style={{ flex: 1, minWidth: 240 }} disabled={locked} onChange={(e) => setDraftUrl(e.target.value)} />
        </form>
        {desktop.connecting && <p className="muted small" role="status" style={{ margin: 0 }}>{tr('Подключаюсь… Окно откроет рабочее место заново, когда всё будет готово.')}</p>}
        {desktop.server_error && <div className="error-box" role="alert">{desktop.server_error}
          {!desktop.connecting && <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => desktopCommand('retry')}>{tr('Повторить')}</button></div>}</div>}
      </SetRow>}
    </SetGroup>
    <SetGroup title={tr('Обновления')}>
      <SetRow title={tr`Версия ${desktop.app_version}`} hint={tr`Канал обновлений: ${CHANNEL_NAME[desktop.settings.channel]}`}>
        <button className="btn" onClick={onUpdates}>{tr('Открыть обновления')}</button>
      </SetRow>
    </SetGroup>
    {desktop.log_dir && <SetGroup title={tr('Поддержка')}>
      <SetRow anchor="logs" title={tr('Журналы программы')} info={HELP.logs} hint={desktop.log_dir}>
        <button className="btn" onClick={() => desktopCommand('logs')}>{tr('Папка журналов')}</button>
      </SetRow>
    </SetGroup>}
  </>
}

// ---------- Обновления программы (в «О программе») ----------
type UpdateDraft = Partial<Pick<DesktopSettings, 'channel' | 'auto_download' | 'auto_install' | 'check_on_start'>>
type UpdateCommand = (c: 'check' | 'install', params?: Record<string, string | boolean>) => void
const isReady = (d: DesktopState) => d.phase === 'ready' && Boolean(d.ready_version)

function updateStatus(d: DesktopState, silent: boolean): string {
  const available = d.available
  if (d.phase === 'checking') return tr('Проверяю канал…')
  if (d.phase === 'downloading') return tr`Скачиваю ${available?.version ?? tr('обновление')}…`
  if (d.phase === 'installing') return tr('Запускаю установку…')
  if (isReady(d)) {
    return silent && d.settings.auto_install
      ? tr`Версия ${d.ready_version} скачана и проверена. Она установится, когда вы закроете программу, или установите сейчас.`
      : tr`Версия ${d.ready_version} скачана и проверена. Установите, когда удобно.`
  }
  if (available) return tr`Доступна версия ${available.version}${available.version.includes('-') ? ' (Beta)' : ''}.`
  return d.last_check ? tr('Установлена последняя версия канала.') : tr('Ещё не проверялось.')
}

function UpdateNotices({ desktop }: { desktop: DesktopState }) {
  const lk = lockedOf(desktop)
  return <>
    {!desktop.updates_supported && !lk.updates && <p className="notice n-warn small" style={{ margin: 0 }}>{tr('Для этой системы автоматических обновлений нет. Скачайте программу со страницы релизов.')}</p>}
    {desktop.update_mode === 'off' && lk.updates && <p className="notice n-info small" style={{ margin: 0 }}>{tr('Автоматические обновления выключены администратором компании.')}</p>}
    {desktop.update_mode === 'notify' && <p className="notice n-info small" style={{ margin: 0 }}>{tr('Программа установлена администратором на этот компьютер: она сообщит о новой версии, а установит её администратор.')}</p>}
  </>
}

function ChannelPick({ value, disabled, tip, onPick }: { value: Channel; disabled: boolean; tip: string | undefined; onPick: (c: Channel) => void }) {
  return (
    <div className="mode-pick" role="radiogroup" aria-label={tr('Канал обновлений')}>
      <RadioCard name="channel" title={CHANNEL_NAME.stable} hint={tr('Проверенные выпуски. Рекомендуем для работы.')} tip={tip}
        checked={value === 'stable'} disabled={disabled} onSelect={() => onPick('stable')} />
      <RadioCard name="channel" title={CHANNEL_NAME.beta} hint={tr('Новые возможности раньше, но возможны ошибки.')} tip={tip}
        checked={value === 'beta'} disabled={disabled} onSelect={() => onPick('beta')} />
    </div>
  )
}

function UpdateToggles({ values, on, locked, onChange }: {
  values: DesktopSettings; on: boolean; locked: DesktopLocked; onChange: (patch: UpdateDraft) => void
}) {
  return <>
    <SetRow anchor="auto-download" title={tr('Проверять и скачивать обновления автоматически')} info={HELP.autoDownload}>
      <Toggle label={tr('Проверять и скачивать обновления автоматически')} checked={values.auto_download} disabled={!on || locked.auto_download}
        title={locked.auto_download ? MANAGED_HINT : undefined} onChange={(x) => onChange({ auto_download: x })} />
    </SetRow>
    <SetRow anchor="check-on-start" title={tr('Проверять обновления при запуске')}
      info={HELP.checkOnStart}>
      <Toggle label={tr('Проверять обновления при запуске')} checked={values.check_on_start ?? true} disabled={!on}
        onChange={(x) => onChange({ check_on_start: x })} />
    </SetRow>
    <SetRow anchor="auto-install" title={tr('Устанавливать обновления автоматически')}
      info={HELP.autoInstall}>
      <Toggle label={tr('Устанавливать обновления автоматически')} checked={values.auto_install}
        disabled={!on || !values.auto_download || locked.auto_install} title={locked.auto_install ? MANAGED_HINT : undefined}
        onChange={(x) => onChange({ auto_install: x })} />
    </SetRow>
  </>
}

function UpdateButtons({ desktop, blocked, notifyOnly, onCommand }: {
  desktop: DesktopState; blocked: boolean; notifyOnly: boolean; onCommand: UpdateCommand
}) {
  const available = desktop.available
  const ready = isReady(desktop)
  const idle = desktop.phase === 'idle' || desktop.phase === 'ready'
  return (
    <div className="row">
      <button className="btn" disabled={!desktop.updates_supported || !idle || blocked} onClick={() => onCommand('check')}><Icon name="refresh" />{tr('Проверить сейчас')}</button>
      {desktop.phase === 'idle' && available && !ready && !notifyOnly && <button className="btn" disabled={blocked} onClick={() => onCommand('check', { download: true })}><Icon name="download" />{tr`Скачать ${available.version}`}</button>}
      {ready && !notifyOnly && <button className="btn primary" disabled={blocked} onClick={() => onCommand('install')}>{desktop.install_label || tr('Установить')}</button>}
    </div>
  )
}

function UpdatesBlock() {
  const desktop = useDesktop()
  const ask = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<UpdateDraft>({})
  const changed = desktop ? Object.fromEntries(Object.entries(draft).filter(([k, v]) => (desktop.settings[k as keyof UpdateDraft] ?? true) !== v)) as UpdateDraft : {}
  const dirty = Object.keys(changed).length > 0
  useUnsaved(dirty, async () => {
    const err = await desktopCommand('save', { ...changed })
    if (err) throw new Error(err)
    setDraft({})
  }, () => setDraft({}))
  if (!desktop) return <section className="set-block"><h2>{tr('Обновления программы')}</h2><p className="muted" style={{ margin: 0 }}>{tr('Загрузка…')}</p></section>
  const values = { ...desktop.settings, ...draft }
  const set = (patch: UpdateDraft) => setDraft((d) => ({ ...d, ...patch }))
  const cmd = async (c: 'check' | 'install', params: Record<string, string | boolean> = {}) => {
    setBusy(true); setError('')
    const err = await desktopCommand(c, params)
    setBusy(false)
    if (err) setError(err)
  }
  const setChannel = async (ch: Channel) => {
    if (ch === values.channel) return
    if (ch === 'beta' && desktop.settings.channel !== 'beta' && !await ask({ title: tr('Перейти на канал Beta?'), ok: tr('Перейти на Beta'),
      text: tr('Программа будет получать предварительные версии, в них возможны ошибки. Вернуться на стабильный канал можно в любой момент: стабильная версия придёт, когда станет новее установленной.') })) return
    set({ channel: ch })
  }
  const lk = lockedOf(desktop)
  // Программу поставил администратор (или выключил обновления политикой): только сообщаем о новой версии.
  const notifyOnly = (desktop.update_mode ?? 'auto') !== 'auto'
  const on = desktop.updates_supported && !busy
  const available = desktop.available
  const ready = isReady(desktop)
  const status = updateStatus(desktop, !notifyOnly)
  const notes = available?.notes?.replace(/^#+\s*/gm, '').replace(/\*\*/g, '')
  return (
    <section className="set-block" data-set="updates" aria-labelledby="upd-h">
      <div className="row between">
        <h2 id="upd-h">{tr('Обновления программы')}<Info about={tr('Каналы обновлений')} text={HELP.channel} /></h2>
        <span className="muted small">{tr`Установлена версия ${desktop.app_version}`}</span>
      </div>
      <UpdateNotices desktop={desktop} />
      <ChannelPick value={values.channel} disabled={!on || lk.channel} tip={lk.channel ? MANAGED_HINT : undefined} onPick={setChannel} />
      {!notifyOnly && <UpdateToggles values={values} on={on} locked={lk} onChange={set} />}
      <div className={ready ? 'ok-box' : 'notice n-info'} role="status">{status}
        {desktop.phase === 'downloading' && <progress style={{ display: 'block', width: '100%', marginTop: 8 }}
          max={desktop.total ?? undefined} value={desktop.total ? desktop.downloaded : undefined} />}
      </div>
      {notes && <details><summary className="small">{tr`Что нового в ${available?.version}`}</summary><pre className="upd-notes">{notes}</pre></details>}
      {(desktop.error || error) && <p className="error-box" role="alert" style={{ margin: 0 }}>{error || desktop.error}</p>}
      <UpdateButtons desktop={desktop} blocked={busy || dirty} notifyOnly={notifyOnly} onCommand={cmd} />
      {dirty && <p className="muted small" style={{ margin: 0 }}>{tr('Проверка и установка станут доступны, когда вы сохраните или сбросите изменения.')}</p>}
      <p className="muted small" style={{ margin: 0 }}>
        {desktop.last_check ? tr`Последняя проверка: ${new Date(desktop.last_check * 1000).toLocaleString(LOCALE)}. ` : ''}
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
  const desktop = useDesktop()
  return (
    <SetGroup title={tr('AI-ассистент рекрутера')}>
      {desktop && <SetRow title={tr('Версия')}><span className="srow-value">{desktop.app_version}</span></SetRow>}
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
    <Sheet title={tr('Учётная запись')} onClose={noop}>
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
  useEffect(() => { api.transferStatus().then(setP).catch(noop) }, [])
  useEffect(() => {
    if (p?.state !== 'running') return undefined
    const timer = setTimeout(() => api.transferStatus().then(setP).catch(noop), 1000)
    return () => clearTimeout(timer)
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
              {p.state === 'running' && tr`Переношу на ${p.server}: вакансий ${p.vacancies} из ${p.vacancies_total}, резюме ${p.candidates} из ${p.candidates_total}…`}
              {p.state === 'done' && <>{tr`Готово: на ${p.server} перенесено вакансий ${p.vacancies}, резюме ${p.candidates}${p.skipped ? tr` (из них ${p.skipped} уже были на сервере)` : ''}. Теперь переключите программу на сервер: «Настройки → Программа → Режим работы».`}
                {isDesktop() && <div style={{ marginTop: 8 }}><button className="btn" onClick={onProgram}>{tr('Открыть «Программа»')}</button></div>}</>}
              {p.state === 'error' && tr`Перенос остановлен: ${p.error}`}
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )
}

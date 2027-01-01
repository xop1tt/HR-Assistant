import { inBackground } from '../inBackground'
import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { LangSwitch } from './LangSwitch'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api'
import type { AICatalog, User } from '../types'
import { ConnectFlow } from './AIConnect'
import { SetGroup, SetRow } from './SettingsUI'
import { HelloButton, HelloReset } from './HelloReset'
import { Icon } from './Icon'
import { KeepButtons } from './KeepSecret'
import { useConfirm } from './Overlay'
import { initials } from './TopBar'
import { CodeStep, needsCode, TwoFactorRow } from './TwoFactor'
import { useUnsaved } from './Unsaved'
import { canLeave } from '../router'

// Учётная запись: вход на этом компьютере, код восстановления, мастер первого запуска,
// раздел настроек «Учётная запись» (имя, логин, пароль, фото) и аватар в меню слева.

const PW_HINT = tr('Не короче 10 символов, буквы и цифры.')
const LOGIN_HINT = tr('От 3 до 64 символов: буквы, цифры, точка, дефис, подчёркивание или @.')
const rulesText = (rules?: string) => rules ? `${rules.charAt(0).toUpperCase() + rules.slice(1)}.` : PW_HINT

export function Avatar({ user, big }: { user: User; big?: boolean }) {
  const who = user.name || user.email
  const version = user.avatar_version ?? 0
  // Помним, какое именно фото не загрузилось: новое покажется само, без сброса в эффекте.
  const [broken, setBroken] = useState(0)
  const cls = big ? 'avatar big' : 'avatar'
  if (version > 0 && broken !== version) return <img className={cls} src={api.avatarUrl(version)} alt="" aria-hidden="true" onError={() => setBroken(version)} />
  return <span className={cls} aria-hidden="true">{initials(who)}</span>
}

// ---------- Код восстановления ----------
// Показывается один раз: после настройки, после восстановления пароля и при выпуске нового кода.
// Без doneLabel кнопки нет: мастер ставит свою «Дальше» в подвал и узнаёт об отметке через onSaved.
export function RecoveryCode({ code, login, doneLabel, onDone, onSaved }: {
  code: string; login: string; doneLabel?: string; onDone?: () => void; onSaved?: (v: boolean) => void
}) {
  const [saved, setSaved] = useState(false)
  const file = tr`AI-ассистент рекрутера — код восстановления пароля\r\n\r\nЛогин: ${login}\r\nКод: ${code}\r\n\r\n`
    + tr('Код нужен, если вы забудете пароль: на экране входа нажмите «Забыли пароль?».\r\n')
    + tr('После использования код меняется на новый.\r\n')
  return (
    <div className="stack">
      <p style={{ margin: 0 }}>{tr('Если вы забудете пароль, этот код вернёт доступ. Сохраните его')} <b>{tr('не на этом компьютере')}</b>{tr(': запишите на бумаге или сохраните файл в надёжное место.')}</p>
      <div className="recovery-code" aria-label={tr('Код восстановления')}>{code}</div>
      <KeepButtons value={code} file={file} fileName={tr('Код восстановления HR Assistant.txt')} />
      <p className="muted small" style={{ margin: 0 }}>{tr('Код показывается один раз.')}<Info about={tr('Код восстановления')} text={HELP.recovery} /></p>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => { setSaved(e.target.checked); onSaved?.(e.target.checked) }} />{tr('Я сохранил(а) код в надёжном месте')}</label>
      {doneLabel && <button type="button" className="btn primary" disabled={!saved} onClick={onDone}>{doneLabel}</button>}
    </div>
  )
}

// ---------- Вход на этом компьютере ----------
type LocalMode = 'login' | 'recover'
interface LocalForm { login: string; password: string; repeat: string; code: string; remember: boolean }
const EMPTY: LocalForm = { login: '', password: '', repeat: '', code: '', remember: false }

export function LocalAuth({ notice, onSignedIn }: { notice?: string; onSignedIn: (u: User) => void }) {
  const [mode, setMode] = useState<LocalMode>('login')
  const [form, setForm] = useState(EMPTY)
  const change = (patch: Partial<LocalForm>) => setForm((f) => ({ ...f, ...patch }))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ code: string; user: User } | null>(null)
  // Пароль или код восстановления принят, программа ждёт код из приложения.
  const [codeStep, setCodeStep] = useState(false)
  // Разрешение задать новый пароль после Windows Hello.
  const [hello, setHello] = useState('')

  const switchTo = (m: LocalMode) => { setMode(m); setError(''); change({ password: '', repeat: '' }) }
  const signIn = async (second = '') => {
    const { login, password, remember, code } = form
    setBusy(true); setError('')
    try {
      if (mode === 'login') onSignedIn(await api.login(login.trim(), password, remember, second))
      else {
        const result = await api.recover({ login: login.trim(), recovery_code: code.trim(), new_password: password, ...(second && { code: second }) })
        setDone({ code: result.recovery_code, user: result.user })
      }
    } catch (err) {
      if (needsCode(err)) setCodeStep(true)
      else setError(err instanceof ApiError && err.status === 401 && mode === 'recover' && !second
        ? tr('Логин или код не подходят. Проверьте раскладку и что код — последний выданный: после восстановления он меняется.')
        : (err as Error).message)
    } finally { setBusy(false) }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (mode === 'recover' && form.password !== form.repeat) { setError(tr('Пароли не совпадают')); return }
    await signIn()
  }

  if (done) return <PasswordChanged code={done.code} user={done.user} onDone={() => onSignedIn(done.user)} />
  if (hello) {
    return <HelloReset token={hello} onDone={(r) => setDone({ code: r.recovery_code, user: r.user })} onBack={() => { setHello(''); switchTo('login') }} />
  }
  if (codeStep) return <CodeStep busy={busy} error={error} onCode={signIn} onBack={() => { setCodeStep(false); switchTo(mode) }} />

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">{tr('AI-ассистент рекрутера')}</div>
          <h1>{mode === 'login' ? tr('Вход') : tr('Восстановление пароля')}</h1>
          {mode === 'recover' && <p className="muted" style={{ margin: '6px 0 0' }}>{tr('Нужен код восстановления, который программа показала при настройке учётной записи.')}</p>}
        </div>
        {notice && mode === 'login' && <p className="notice n-warn" role="status">{notice}</p>}
        <LocalFields mode={mode} form={form} onChange={change} />
        {error && <p className="error-box" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>{busy ? tr('Подождите…') : mode === 'login' ? tr('Войти') : tr('Сменить пароль и войти')}</button>
        {mode === 'recover' && <HelloButton onPassed={setHello} />}
        <div className="auth-links">
          {mode === 'login'
            ? <button type="button" className="btn-link" onClick={() => switchTo('recover')}>{tr('Забыли пароль?')}</button>
            : <button type="button" className="btn-link" onClick={() => switchTo('login')}>{tr('Я вспомнил(а) пароль')}</button>}
        </div>
        {mode === 'login' && <LangSwitch />}
      </form>
    </div>
  )
}

// Поля входа или восстановления: логин и пароль есть в обоих случаях.
function LocalFields({ mode, form, onChange }: { mode: LocalMode; form: LocalForm; onChange: (patch: Partial<LocalForm>) => void }) {
  const recover = mode === 'recover'
  return (
    <>
      <label className="field">{tr('Логин')}
        <input required value={form.login} onChange={(e) => onChange({ login: e.target.value })} autoComplete="username" autoCapitalize="none" spellCheck={false} />
      </label>
      {recover && <label className="field">{tr('Код восстановления')}
        <input required value={form.code} onChange={(e) => onChange({ code: e.target.value })} autoComplete="off" spellCheck={false} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
      </label>}
      <label className="field">{recover ? tr('Новый пароль') : tr('Пароль')}
        <input type="password" required value={form.password} onChange={(e) => onChange({ password: e.target.value })}
          autoComplete={recover ? 'new-password' : 'current-password'} minLength={recover ? 10 : undefined} />
        {recover && <span className="muted small">{PW_HINT}</span>}
      </label>
      {recover && <label className="field">{tr('Повторите новый пароль')}
        <input type="password" required value={form.repeat} onChange={(e) => onChange({ repeat: e.target.value })} autoComplete="new-password" />
      </label>}
      {!recover && <label className="check" title={tr('Пароль не будет спрашиваться при запуске программы 30 дней')}>
        <input type="checkbox" checked={form.remember} onChange={(e) => onChange({ remember: e.target.checked })} />{tr('Запомнить меня на этом компьютере')}
      </label>}
    </>
  )
}

// Пароль сменили: прежний код восстановления больше не действует, показываем новый.
function PasswordChanged({ code, user, onDone }: { code: string; user: User; onDone: () => void }) {
  return (
    <div className="auth">
      <div className="auth-card stack">
        <div><div className="brand">{tr('AI-ассистент рекрутера')}</div><h1>{tr('Пароль изменён')}</h1></div>
        <p className="muted" style={{ margin: 0 }}>{tr('Старый код восстановления больше не действует. Вот новый:')}</p>
        <RecoveryCode code={code} login={user.email} doneLabel={tr('Продолжить работу')} onDone={onDone} />
      </div>
    </div>
  )
}

// ---------- Фото учётной записи ----------
function AvatarPicker({ user, onUser, buttonsOnly }: { user: User; onUser: (u: User) => void; buttonsOnly?: boolean }) {
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pick = async (f: File | undefined) => {
    if (!f) return
    setBusy(true); setError('')
    try {
      const result = await api.uploadAvatar(f)
      onUser({ ...user, avatar_version: result.avatar_version })
    } catch (e) { setError((e as Error).message) } finally {
      setBusy(false)
      if (file.current) file.current.value = ''
    }
  }
  const remove = async () => {
    setBusy(true); setError('')
    try { await api.deleteAvatar(); onUser({ ...user, avatar_version: 0 }) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  if (buttonsOnly) return <>
    <button type="button" className="btn" disabled={busy} onClick={() => file.current?.click()}>
      <Icon name="upload" />{busy ? tr('Загружаю…') : user.avatar_version ? tr('Заменить фото') : tr('Выбрать фото')}</button>
    {Boolean(user.avatar_version) && <button type="button" className="btn" disabled={busy} onClick={remove}><Icon name="trash" />{tr('Убрать')}</button>}
    <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
    {error && <p className="error-box" role="alert" style={{ flexBasis: '100%' }}>{error}</p>}
  </>
  return (
    <div className="stack-s">
      <div className="row" style={{ alignItems: 'center', gap: 16 }}>
        <Avatar user={user} big />
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => file.current?.click()}>
            <Icon name="upload" />{busy ? tr('Загружаю…') : user.avatar_version ? tr('Заменить фото') : tr('Выбрать фото')}</button>
          {Boolean(user.avatar_version) && <button type="button" className="btn" disabled={busy} onClick={remove}><Icon name="trash" />{tr('Убрать')}</button>}
        </div>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      {error && <p className="error-box" role="alert">{error}</p>}
    </div>
  )
}

// ---------- Мастер первого запуска ----------
const STEPS = [tr('Начало'), tr('Учётная запись'), tr('Код восстановления'), tr('Фото'), tr('ИИ')]

const AI_STEP = STEPS.length - 1
interface AccountForm { name: string; login: string; password: string; repeat: string }

export function FirstRun({ user, onDone }: { user: User; onDone: (u: User, openAi: boolean) => void }) {
  const [step, setStep] = useState(0)
  const [me, setMe] = useState(user)
  const [form, setForm] = useState({ name: ['Владелец', 'Owner'].includes(user.name) ? '' : user.name, login: '', password: '', repeat: '' })
  const change = (patch: Partial<AccountForm>) => setForm((f) => ({ ...f, ...patch }))
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const ai = useAiStep(step === AI_STEP)
  const [codeSaved, setCodeSaved] = useState(false)

  const createAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    if (form.password !== form.repeat) { setError(tr('Пароли не совпадают')); return }
    setBusy(true); setError('')
    try {
      const result = await api.localSetup({ login: form.login.trim(), name: form.name.trim(), password: form.password })
      setMe(result.user); setCode(result.recovery_code); change({ password: '', repeat: '' }); setStep(2)
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  // До создания учётной записи можно вернуться назад; после — нет: код уже выдан.
  const canBack = step === 1 || step === AI_STEP

  return (
    <div className="auth">
      <div className="wizard-card first-run" role="dialog" aria-modal="true" aria-label={tr('Настройка программы')}>
        <header className="wizard-head">
          <h1>{tr('Настройка программы')}</h1>
          <span className="muted small">{tr`Шаг ${step + 1} из ${STEPS.length}`}</span>
        </header>
        <StepList step={step} />
        <div className="wizard-body">
          {step === 0 && <Welcome />}
          {step === 1 && <AccountStep form={form} onChange={change} rules={user.password_rules} error={error} onSubmit={createAccount} />}
          {step === 2 && <div className="stack">
            <h2 style={{ margin: 0 }}>{tr('Код восстановления')}</h2>
            <RecoveryCode code={code} login={me.email} onSaved={setCodeSaved} />
          </div>}

          {step === 3 && <div className="stack">
            <h2 style={{ margin: 0 }}>{tr('Фото')}</h2>
            <p className="muted" style={{ margin: 0 }}>{tr('Необязательно. Фото видно только вам — в меню учётной записи.')}</p>
            <AvatarPicker user={me} onUser={setMe} />
          </div>}

          {step === AI_STEP && <ConnectStep ai={ai} />}
        </div>
        <footer className="wizard-foot">
          {canBack && <button type="button" className="btn" disabled={busy} onClick={() => { setError(''); setStep(step - 1) }}>{tr('Назад')}</button>}
          <span style={{ flex: 1 }} />
          <NextButton step={step} busy={busy} codeSaved={codeSaved} hasPhoto={Boolean(me.avatar_version)} ai={ai.ready} onNext={() => setStep(step + 1)} onDone={() => onDone(me, false)} />
        </footer>
      </div>
    </div>
  )
}

// Часть мастера про ИИ: подключён ли он уже, список провайдеров и ответ только что подключённого.
// Живёт в самом мастере: шаг можно закрыть кнопкой «Назад» и открыть снова.
function useAiStep(open: boolean) {
  const [ready, setReady] = useState<boolean | null>(null)
  const [catalog, setCatalog] = useState<AICatalog | null>(null)
  const [connected, setConnected] = useState('')
  useEffect(() => {
    if (!open || ready !== null) return
    api.aiStatus().then((s) => setReady(Object.keys(s.roles).length > 0)).catch(() => setReady(false))
    api.aiCatalog().then(setCatalog).catch(() => setCatalog(null))
  }, [open, ready])
  return { ready, catalog, connected, onConnected: (r: { message: string }) => { setConnected(r.message); setReady(true) } }
}

function StepList({ step }: { step: number }) {
  return (
    <ol className="steps" aria-label={tr('Шаги')}>
      {STEPS.map((s, i) => (
        <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
          <span className="num">{i < step ? <Icon name="check" /> : i + 1}</span>{s}
        </li>
      ))}
    </ol>
  )
}

function Welcome() {
  return (
    <div className="stack">
      <div className="row between"><h2 style={{ margin: 0 }}>{tr('Добро пожаловать')}</h2><LangSwitch /></div>
      <p style={{ margin: 0 }}>{tr('Программа помогает разбирать отклики: сравнивает резюме с требованиями вакансии, показывает, на чём основана оценка, и оставляет решение за вами.')}</p>
      <ul className="first-run-list">
        <li><b>{tr('Данные остаются на этом компьютере.')}</b> {tr('Резюме, вакансии и решения хранятся здесь; в модель ИИ уходит только обезличенный текст.')}</li>
        <li><b>{tr('Вход по логину и паролю.')}</b> {tr('Сейчас создадим учётную запись, чтобы никто другой за этим компьютером не открыл ваши данные.')}</li>
        <li><b>{tr('Модель ИИ подключается отдельно.')}</b> {tr('Без неё резюме загружаются, но не оцениваются — программа скажет об этом прямо.')}</li>
      </ul>
      <p className="muted small" style={{ margin: 0 }}>{tr('Настройка займёт пару минут. Всё, кроме учётной записи, можно изменить позже в «Настройках».')}</p>
    </div>
  )
}

function AccountStep({ form, onChange, rules, error, onSubmit }: {
  form: AccountForm; onChange: (patch: Partial<AccountForm>) => void; rules?: string; error: string; onSubmit: (e: React.FormEvent) => void
}) {
  return (
    <form id="account-form" className="stack" onSubmit={onSubmit}>
      <h2 style={{ margin: 0 }}>{tr('Учётная запись')}</h2>
      <label className="field">{tr('Ваше имя')}
        <input value={form.name} onChange={(e) => onChange({ name: e.target.value })} autoComplete="name" placeholder={tr('Например, Анна Смирнова')} />
        <span className="muted small">{tr('Видно в меню слева и в журнале действий.')}</span>
      </label>
      <label className="field">{tr('Логин')}
        <input required value={form.login} onChange={(e) => onChange({ login: e.target.value })} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} />
        <span className="muted small">{tr`${LOGIN_HINT} Регистр не важен.`}</span>
      </label>
      <label className="field">{tr('Пароль')}
        <input type="password" required minLength={10} value={form.password} onChange={(e) => onChange({ password: e.target.value })} autoComplete="new-password" />
        <span className="muted small">{rulesText(rules)}</span>
      </label>
      <label className="field">{tr('Повторите пароль')}
        <input type="password" required value={form.repeat} onChange={(e) => onChange({ repeat: e.target.value })} autoComplete="new-password" />
      </label>
      {error && <p className="error-box" role="alert">{error}</p>}
    </form>
  )
}

function ConnectStep({ ai: { ready, catalog, connected, onConnected } }: { ai: ReturnType<typeof useAiStep> }) {
  return (
    <div className="stack">
      <h2 style={{ margin: 0 }}>{tr('Подключите ИИ')}</h2>
      {ready === null ? <p className="muted" style={{ margin: 0 }}>{tr('Проверяю…')}</p>
        : ready ? <p className={connected ? 'ok-box' : 'notice n-info'} style={{ margin: 0 }}>{connected
          ? connected
          : tr('ИИ уже подключён: резюме будут оцениваться сразу после загрузки.')}</p>
          : <>
            <p style={{ margin: 0 }}>{tr('ИИ читает резюме и сравнивает их с вакансией. Выберите провайдера и вставьте ключ с его сайта — программа проверит ключ и всё настроит сама. Ключ хранится на этом компьютере в зашифрованном виде.')}</p>
            {catalog
              ? <ConnectFlow catalog={catalog} onConnected={onConnected} />
              : <p className="muted" style={{ margin: 0 }}>{tr('Загружаю список провайдеров…')}</p>}
            <p className="muted small" style={{ margin: 0 }}>{tr('Можно и позже, в «Настройки → ИИ». Пока ИИ не подключён, резюме загружаются, но не оцениваются.')}</p>
          </>}
    </div>
  )
}

// Главная кнопка внизу: у каждого шага своя.
function NextButton({ step, busy, codeSaved, hasPhoto, ai, onNext, onDone }: {
  step: number; busy: boolean; codeSaved: boolean; hasPhoto: boolean; ai: boolean | null; onNext: () => void; onDone: () => void
}) {
  switch (step) {
    case 0: return <button className="btn primary" onClick={onNext}>{tr('Начать')}</button>
    case 1: return <button type="submit" className="btn primary" form="account-form" disabled={busy}>{busy ? tr('Создаю…') : tr('Создать учётную запись')}</button>
    case 2: return <button className="btn primary" disabled={!codeSaved} title={codeSaved ? undefined : tr('Сначала сохраните код и отметьте это')} onClick={onNext}>{tr('Дальше')}</button>
    case 3: return <button className="btn primary" onClick={onNext}>{hasPhoto ? tr('Дальше') : tr('Пропустить')}</button>
    default: return ai
      ? <button className="btn primary" onClick={onDone}>{tr('Начать работу')}</button>
      : <button className="btn" disabled={ai === null} onClick={onDone}>{tr('Пропустить, подключу позже')}</button>
  }
}

// ---------- Настройки → Учётная запись ----------
export function AccountSettings({ user, onUser, onChangePassword, onSignedOut }: {
  user: User; onUser: (u: User) => void; onChangePassword: () => void; onSignedOut: () => void
}) {
  const ask = useConfirm()
  const local = Boolean(user.local_mode)
  const [name, setName] = useState(user.name)
  const [login, setLogin] = useState(user.email)
  const [pw, setPw] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [codePw, setCodePw] = useState('')
  const [newCode, setNewCode] = useState('')
  const loginChanged = local && login.trim().toLowerCase() !== user.email
  const dirty = name.trim() !== user.name || loginChanged

  const saveAll = useUnsaved(dirty, async () => {
    if (loginChanged && !pw) throw new Error(tr('Чтобы сменить логин, введите текущий пароль.'))
    const updated = await api.updateMe({ name: name.trim(), ...(loginChanged ? { login: login.trim(), current_password: pw } : {}) })
    onUser(updated); setName(updated.name); setLogin(updated.email); setPw('')
  }, () => { setName(user.name); setLogin(user.email); setPw('') })
  const regenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try { const result = await api.newRecoveryCode(codePw); setNewCode(result.recovery_code); setCodePw('') } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  const everywhere = async () => {
    if (!canLeave()) return
    if (!await ask({ title: tr('Выйти на всех устройствах?'), ok: tr('Выйти везде'), danger: true,
      text: tr('Закроются все входы под вашей учётной записью, включая этот. На каждом устройстве нужно будет войти заново.') })) return
    try { await api.logoutAll(); onSignedOut() } catch (e) { setError((e as Error).message) }
  }

  return <>
    <div className="profile-head">
      <Avatar user={user} big />
      <div className="grow">
        <div className="profile-name">{user.name || user.email}</div>
        <div className="muted small">{local ? tr`Логин ${user.email}` : `${user.email} · ${user.organization_name} · ${user.role === 'admin' ? tr('владелец') : tr('рекрутер')}`}</div>
      </div>
      {local && <button className="btn danger" onClick={() => { if (canLeave()) onSignedOut() }}><Icon name="logout" />{tr('Выйти')}</button>}
    </div>

    <form onSubmit={(e) => { e.preventDefault(); inBackground(saveAll()) }}>
      <SetGroup title={tr('Профиль')}>
        <SetRow anchor="photo" title={tr('Фото')} hint={tr('JPG, PNG или WebP. Обрежется до квадрата.')}>
          <AvatarPicker user={user} onUser={onUser} buttonsOnly />
        </SetRow>
        <SetRow anchor="name" title={tr('Имя')} labelFor="acc-name">
          <input id="acc-name" className="srow-input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={255} />
        </SetRow>
        {local
          ? <SetRow anchor="login" title={tr('Логин')} hint={LOGIN_HINT} labelFor="acc-login">
            <input id="acc-login" className="srow-input" required value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} />
          </SetRow>
          : <>
            <SetRow title="Email" hint={tr('Это ваш логин. Изменить его в программе нельзя.')}><span className="srow-value">{user.email}</span></SetRow>
            <SetRow title={tr('Организация')}><span className="srow-value">{user.organization_name}</span></SetRow>
            <SetRow title={tr('Роль')}><span className="srow-value">{user.role === 'admin' ? tr('Владелец') : tr('Рекрутер')}</span></SetRow>
          </>}
        {loginChanged && <SetRow title={tr('Текущий пароль')} hint={tr('Нужен, чтобы сменить логин.')} labelFor="acc-pw-cur">
          <input id="acc-pw-cur" className="srow-input" type="password" required value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
        </SetRow>}
      </SetGroup>
      <button type="submit" hidden />
    </form>

    <SetGroup title={tr('Вход и безопасность')}>
      <SetRow anchor="password" title={tr('Пароль')}>
        <button className="btn" onClick={onChangePassword}><Icon name="lock" />{tr('Сменить пароль')}</button>
      </SetRow>
      <TwoFactorRow user={user} onUser={onUser} />
      {!local && <SetRow anchor="logout-all" title={tr('Выйти на всех устройствах')} info={HELP.logoutAll}>
        <button className="btn danger" onClick={everywhere}><Icon name="logout" />{tr('Выйти везде')}</button>
      </SetRow>}
      {local && <SetRow anchor="recovery" title={tr('Код восстановления')} hint={tr('Нужен, если забудете пароль.')} info={HELP.recovery} stack>
        {newCode
          ? <RecoveryCode code={newCode} login={user.email} doneLabel={tr('Готово')} onDone={() => setNewCode('')} />
          : <form className="row" onSubmit={regenerate}>
            <input type="password" required value={codePw} onChange={(e) => setCodePw(e.target.value)} placeholder={tr('Текущий пароль')}
              aria-label={tr('Текущий пароль')} autoComplete="current-password" style={{ flex: 1, minWidth: 200 }} />
            <button type="submit" className="btn" disabled={busy || !codePw}><Icon name="refresh" />{tr('Выпустить новый код')}</button>
          </form>}
      </SetRow>}
    </SetGroup>
    {error && <p className="error-box" role="alert">{error}</p>}
  </>
}

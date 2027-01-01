import { tr } from '../i18n'
import { LangSwitch } from './LangSwitch'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { AuthConfig, User } from '../types'
import { LocalAuth } from './Account'
import { Forgot } from './Recovery'
import { CodeStep, needsCode } from './TwoFactor'

type AuthMode = 'login' | 'register' | 'join'

const ACTION: Record<AuthMode, string> = { login: tr('Войти'), join: tr('Зарегистрироваться'), register: tr('Создать и войти') }
function titleOf(mode: AuthMode, firstRun: boolean): string {
  if (mode === 'login') return tr('Вход')
  if (mode === 'join') return tr('Регистрация сотрудника')
  return firstRun ? tr('Первый запуск: создайте организацию') : tr('Регистрация организации')
}

// Что разрешает сервер: регистрация, заявки сотрудников, первый запуск.
function useAuthConfig() {
  const [cfg, setCfg] = useState<AuthConfig | null>(null)
  const [cfgError, setCfgError] = useState('')
  const loadConfig = () => {
    setCfgError('')
    api.authConfig()
      .then(setCfg)
      .catch((e) => setCfgError((e as Error).message))
  }
  useEffect(loadConfig, [])
  return { cfg, cfgError, loadConfig }
}

interface AuthForm { email: string; password: string; organization: string; name: string; setupToken: string }
const EMPTY: AuthForm = { email: '', password: '', organization: '', name: '', setupToken: '' }

export function AuthScreen({ onSignedIn, notice }: { onSignedIn: (u: User) => void; notice?: string }) {
  const { cfg, cfgError, loadConfig } = useAuthConfig()
  const [picked, setMode] = useState<AuthMode | null>(null)
  // Пока организации нет, начинаем с её создания.
  const mode = picked ?? (cfg?.first_run ? 'register' : 'login')
  const [form, setForm] = useState(EMPTY)
  const change = (patch: Partial<AuthForm>) => setForm((f) => ({ ...f, ...patch }))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Заявка сотрудника отправлена и ждёт одобрения владельца.
  const [pending, setPending] = useState('')
  // Пароль принят, сервер ждёт код из приложения.
  const [codeStep, setCodeStep] = useState(false)
  const [forgot, setForgot] = useState(false)

  const switchTo = (m: AuthMode) => { setMode(m); setError('') }

  // Вход, регистрация организации или заявка сотрудника. null — заявка ждёт одобрения, входить пока некуда.
  const enter = async (code: string): Promise<User | null> => {
    const { organization, name, password } = form
    const email = form.email.trim()
    if (mode === 'login') return api.login(email, password, false, code)
    if (mode === 'register') {
      return api.register({ organization, name, email, password, ...(cfg?.setup_token_required ? { setup_token: form.setupToken.trim() } : {}) })
    }
    const result = await api.join({ name: name.trim(), email, password })
    if (result.pending || !result.user) { setPending(result.organization_name); change({ password: '' }); return null }
    return result.user
  }

  const signIn = async (code = '') => {
    setBusy(true)
    setError('')
    try {
      const signedIn = await enter(code)
      if (!signedIn) return
      // Сервер принял вход, но браузер мог не сохранить cookie (например, «только для HTTPS» на адресе http).
      // Тогда следующий же запрос вернётся без входа: говорим об этом прямо, а не показываем форму снова.
      try { await api.me() } catch (err) {
        if (err instanceof ApiError && err.status === 401) { setError(cookieProblem()); return }
        throw err
      }
      onSignedIn(signedIn)
    } catch (err) {
      if (needsCode(err)) setCodeStep(true)
      else setError((err as Error).message)
    } finally { setBusy(false) }
  }
  const submit = (e: React.FormEvent) => { e.preventDefault(); return signIn() }

  // Программа на этом компьютере: вход по логину и паролю, забытый пароль — по коду восстановления.
  if (cfg?.local_mode) return <LocalAuth notice={notice} onSignedIn={onSignedIn} />

  const again = () => { change({ password: '' }); setError('') }
  if (forgot) return <Forgot mail={Boolean(cfg?.mail_reset)} email={form.email} onBack={() => { setForgot(false); again() }} />
  if (codeStep) return <CodeStep busy={busy} error={error} onCode={signIn} onBack={() => { setCodeStep(false); again() }} />

  if (pending) return <JoinSent organization={pending} onBack={() => { setPending(''); switchTo('login') }} />

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">{tr('AI-ассистент рекрутера')}</div>
          <h1>{titleOf(mode, Boolean(cfg?.first_run))}</h1>
        </div>
        {cfgError && <NoServer reason={cfgError} onRetry={loadConfig} />}
        {notice && mode === 'login' && <p className="notice n-warn" role="status">{notice}</p>}
        <AuthFields mode={mode} form={form} onChange={change} withToken={Boolean(cfg?.setup_token_required)} />
        {error && <p className="error-box" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy || (!cfg && !cfgError)}>{busy ? tr('Подождите…') : ACTION[mode]}</button>
        <OtherWays mode={mode} cfg={cfg} onSwitch={switchTo} onForgot={() => setForgot(true)} />
        <LangSwitch />
      </form>
    </div>
  )
}

// Поля формы: у входа, заявки сотрудника и регистрации организации они разные.
function AuthFields({ mode, form, onChange, withToken }: { mode: AuthMode; form: AuthForm; onChange: (patch: Partial<AuthForm>) => void; withToken: boolean }) {
  const register = mode === 'register'
  return (
    <>
      {register && withToken && <label className="field">{tr('Код первого запуска')}
        <input required value={form.setupToken} onChange={(e) => onChange({ setupToken: e.target.value })} autoComplete="off" spellCheck={false} />
        <span className="muted small">{tr('Его задал администратор сервера при установке (HRA_SETUP_TOKEN).')}</span>
      </label>}
      {register && <label className="field">{tr('Название компании')}
        <input required value={form.organization} onChange={(e) => onChange({ organization: e.target.value })} autoComplete="organization" />
      </label>}
      {mode !== 'login' && <label className="field">{tr('Ваше имя')}
        <input required={mode === 'join'} value={form.name} onChange={(e) => onChange({ name: e.target.value })} autoComplete="name" />
      </label>}
      <label className="field">{mode === 'join' ? tr('Рабочий email') : 'Email'}
        <input type="email" required value={form.email} onChange={(e) => onChange({ email: e.target.value })} autoComplete="username" />
      </label>
      <label className="field">{tr('Пароль')}
        <input type="password" required value={form.password} onChange={(e) => onChange({ password: e.target.value })}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={register ? 10 : undefined} />
      </label>
      {register && <p className="muted small">{tr('Не короче 10 символов, буквы и цифры. Вы станете администратором организации.')}</p>}
      {mode === 'join' && <p className="muted small">{tr('Требования к паролю задаёт администратор компании. Если пароль не подойдёт, мы подскажем, что изменить.')}</p>}
    </>
  )
}

// Заявка сотрудника ушла: войти он сможет, когда её одобрят.
function JoinSent({ organization, onBack }: { organization: string; onBack: () => void }) {
  return (
    <div className="auth">
      <div className="auth-card stack">
        <div className="brand">{tr('AI-ассистент рекрутера')}</div>
        <h1>{tr('Заявка отправлена')}</h1>
        <p>{tr`Администратор ${organization} получит её в разделе «Пользователи». Как только он одобрит заявку, войдите с этим email и паролем.`}</p>
        <button className="btn primary" onClick={onBack}>{tr('Ко входу')}</button>
      </div>
    </div>
  )
}

function NoServer({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  return (
    <div className="error-box" role="alert">
      {tr`Сервер не ответил: ${reason}. Проверьте подключение.`}
      <div style={{ marginTop: 8 }}><button type="button" className="btn sm" onClick={onRetry}>{tr('Повторить')}</button></div>
    </div>
  )
}

// Ссылки под формой: другие способы войти или зарегистрироваться, если сервер их разрешает.
function OtherWays({ mode, cfg, onSwitch, onForgot }: { mode: AuthMode; cfg: AuthConfig | null; onSwitch: (m: AuthMode) => void; onForgot: () => void }) {
  return (
    <>
      <div className="auth-links">
        {mode === 'login' && cfg && !cfg.first_run && <button type="button" className="btn-link" onClick={onForgot}>{tr('Не могу войти')}</button>}
        {mode !== 'login' && !cfg?.first_run && <button type="button" className="btn-link" onClick={() => onSwitch('login')}>{tr('У меня уже есть аккаунт')}</button>}
        {mode !== 'join' && cfg?.join_allowed && <button type="button" className="btn-link" onClick={() => onSwitch('join')}>{tr('Зарегистрироваться сотрудником компании')}</button>}
        {mode !== 'register' && cfg?.signup_allowed && !cfg.first_run && <button type="button" className="btn-link" onClick={() => onSwitch('register')}>{tr('Зарегистрировать новую организацию')}</button>}
      </div>
      {mode === 'login' && cfg && !cfg.join_allowed && !cfg.first_run &&
        <p className="muted small" style={{ margin: 0 }}>{tr('Нет учётной записи? Попросите администратора компании прислать приглашение.')}</p>}
    </>
  )
}

// Почему вход не сохранился: адрес без HTTPS, а сервер просит хранить вход только для HTTPS.
function cookieProblem() {
  const http = location.protocol === 'http:'
  return http
    ? tr('Сервер принял пароль, но браузер не сохранил вход: адрес открыт без HTTPS. Попросите администратора включить HTTPS на сервере или, для внутренней сети, задать HRA_COOKIE_SECURE=false.')
    : tr('Сервер принял пароль, но браузер не сохранил вход. Разрешите cookie для этого адреса и попробуйте снова.')
}

export function ChangePassword({ forced, expired, rules, onDone, onCancel }: {
  forced?: boolean; expired?: boolean; rules?: string; onDone: () => void; onCancel?: () => void
}) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (next !== repeat) { setError(tr('Пароли не совпадают')); return }
    setBusy(true)
    setError('')
    try { await api.changePassword(current, next); onDone() } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <h1>{expired ? tr('Срок действия пароля истёк') : forced ? tr('Задайте свой пароль') : tr('Смена пароля')}</h1>
        {expired
          ? <p className="muted">{tr('По правилам вашей организации пароль нужно периодически менять. Придумайте новый, чтобы продолжить.')}</p>
          : forced && <p className="muted">{tr('Администратор выдал временный пароль. Придумайте свой, чтобы продолжить.')}</p>}
        <label className="field">{forced && !expired ? tr('Временный пароль') : tr('Текущий пароль')}
          <input type="password" required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </label>
        <label className="field">{tr('Новый пароль')}
          <input type="password" required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" aria-describedby="pw-rules" />
          <span id="pw-rules" className="muted small">{rules ? `${rules.charAt(0).toUpperCase() + rules.slice(1)}.` : tr('Не короче 10 символов, буквы и цифры.')}</span>
        </label>
        <label className="field">{tr('Повторите новый пароль')}
          <input type="password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
        </label>
        {error && <p className="error-box" role="alert">{error}</p>}
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy}>{tr('Сохранить')}</button>
          {onCancel && <button type="button" className="btn" onClick={onCancel}>{tr('Отмена')}</button>}
        </div>
      </form>
    </div>
  )
}

// Принятие приглашения по ссылке #/invite/<токен>: имя, email и свой пароль — и сразу вход.
export function InviteScreen({ token, onSignedIn }: { token: string; onSignedIn: (u: User) => void }) {
  const [info, setInfo] = useState<{ organization_name: string; role: string; email: string; password_rules?: string } | null>(null)
  const [missing, setMissing] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api.inviteInfo(token).then((i) => { setInfo(i); setEmail(i.email) }).catch((e) => setMissing((e as Error).message))
  }, [token])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      const user = await api.acceptInvite(token, { name, email, password })
      location.hash = '#/'
      onSignedIn(user)
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="auth">
      {missing
        ? <div className="auth-card stack"><div className="brand">{tr('AI-ассистент рекрутера')}</div><h1>{tr('Приглашение недействительно')}</h1>
            <p className="muted">{missing}</p>
            <button className="btn-link" onClick={() => { location.hash = '#/'; location.reload() }}>{tr('Ко входу')}</button></div>
        : <form className="auth-card stack" onSubmit={submit}>
            <div>
              <div className="brand">{tr('AI-ассистент рекрутера')}</div>
              <h1>{info ? tr`Приглашение: ${info.organization_name}` : tr('Приглашение…')}</h1>
              {info && <p className="muted">{tr`Роль: ${info.role === 'admin' ? tr('владелец') : tr('рекрутер')}. Задайте имя и пароль — и сразу начнёте работать.`}</p>}
            </div>
            <label className="field">{tr('Ваше имя')}
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </label>
            <label className="field">Email
              <input type="email" required readOnly={Boolean(info?.email)} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
            </label>
            <label className="field">{tr('Пароль')}
              <input type="password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <p className="muted small">{info?.password_rules ? `${info.password_rules.charAt(0).toUpperCase() + info.password_rules.slice(1)}.` : tr('Не короче 10 символов, буквы и цифры.')}</p>
            {error && <p className="error-box" role="alert">{error}</p>}
            <button type="submit" className="btn primary" disabled={busy || !info}>{busy ? tr('Подождите…') : tr('Присоединиться')}</button>
          </form>}
    </div>
  )
}

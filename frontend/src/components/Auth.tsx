import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { AuthConfig, User } from '../types'

type AuthMode = 'login' | 'register' | 'join'

export function AuthScreen({ onSignedIn, notice }: { onSignedIn: (u: User) => void; notice?: string }) {
  const [mode, setMode] = useState<AuthMode>('login')
  const [cfg, setCfg] = useState<AuthConfig | null>(null)
  const [cfgError, setCfgError] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [organization, setOrganization] = useState('')
  const [name, setName] = useState('')
  const [setupToken, setSetupToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Заявка сотрудника отправлена и ждёт одобрения владельца.
  const [pending, setPending] = useState('')

  const loadConfig = () => {
    setCfgError('')
    api.authConfig()
      .then((c) => { setCfg(c); if (c.first_run) setMode('register') })
      .catch((e) => setCfgError((e as Error).message))
  }
  useEffect(loadConfig, [])

  const switchTo = (m: AuthMode) => { setMode(m); setError('') }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      let u: User
      if (mode === 'join') {
        const r = await api.join({ name: name.trim(), email: email.trim(), password })
        if (r.pending || !r.user) { setPending(r.organization_name); setPassword(''); return }
        u = r.user
      } else {
        u = mode === 'login'
          ? await api.login(email.trim(), password)
          : await api.register({ organization, name, email: email.trim(), password,
            ...(cfg?.setup_token_required ? { setup_token: setupToken.trim() } : {}) })
      }
      // Сервер принял вход, но браузер мог не сохранить cookie (например, «только для HTTPS» на адресе http).
      // Тогда следующий же запрос вернётся без входа: говорим об этом прямо, а не показываем форму снова.
      try { await api.me() } catch (err) {
        if (err instanceof ApiError && err.status === 401) { setError(cookieProblem()); return }
        throw err
      }
      onSignedIn(u)
    } catch (err) {
      setError((err as Error).message)
    } finally { setBusy(false) }
  }

  if (cfg?.local_mode) {
    // Локальный движок программы: вход делает сама программа при запуске.
    return (
      <div className="auth">
        <div className="auth-card stack">
          <div className="brand">AI-ассистент рекрутера</div>
          <h1>Сеанс программы завершён</h1>
          <p className="muted">Закройте программу и откройте её снова. Данные на этом компьютере не пострадали.</p>
        </div>
      </div>
    )
  }

  if (pending) {
    return (
      <div className="auth">
        <div className="auth-card stack">
          <div className="brand">AI-ассистент рекрутера</div>
          <h1>Заявка отправлена</h1>
          <p>Администратор {pending} получит её в разделе «Пользователи». Как только он одобрит заявку, войдите с этим email и паролем.</p>
          <button className="btn primary" onClick={() => { setPending(''); switchTo('login') }}>Ко входу</button>
        </div>
      </div>
    )
  }

  const title = mode === 'login' ? 'Вход'
    : mode === 'join' ? 'Регистрация сотрудника'
      : cfg?.first_run ? 'Первый запуск: создайте организацию' : 'Регистрация организации'
  const action = mode === 'login' ? 'Войти' : mode === 'join' ? 'Зарегистрироваться' : 'Создать и войти'

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">AI-ассистент рекрутера</div>
          <h1>{title}</h1>
        </div>
        {cfgError && <div className="error-box" role="alert">
          Сервер не ответил: {cfgError}. Проверьте подключение.
          <div style={{ marginTop: 8 }}><button type="button" className="btn sm" onClick={loadConfig}>Повторить</button></div>
        </div>}
        {notice && mode === 'login' && <p className="notice n-warn" role="status">{notice}</p>}
        {mode === 'register' && cfg?.setup_token_required && <label className="field">Код первого запуска
          <input required value={setupToken} onChange={(e) => setSetupToken(e.target.value)} autoComplete="off" spellCheck={false} />
          <span className="muted small">Его задал администратор сервера при установке (HRA_SETUP_TOKEN).</span>
        </label>}
        {mode === 'register' && <label className="field">Название компании
          <input required value={organization} onChange={(e) => setOrganization(e.target.value)} autoComplete="organization" />
        </label>}
        {mode !== 'login' && <label className="field">Ваше имя
          <input required={mode === 'join'} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </label>}
        <label className="field">{mode === 'join' ? 'Рабочий email' : 'Email'}
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        <label className="field">Пароль
          <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 10 : undefined} />
        </label>
        {mode === 'register' && <p className="muted small">Не короче 10 символов, буквы и цифры. Вы станете администратором организации.</p>}
        {mode === 'join' && <p className="muted small">Требования к паролю задаёт администратор компании. Если пароль не подойдёт, мы подскажем, что изменить.</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
        <button className="btn primary" disabled={busy || (!cfg && !cfgError)}>{busy ? 'Подождите…' : action}</button>
        <div className="auth-links">
          {mode !== 'login' && !cfg?.first_run && <button type="button" className="btn-link" onClick={() => switchTo('login')}>У меня уже есть аккаунт</button>}
          {mode !== 'join' && cfg?.join_allowed && <button type="button" className="btn-link" onClick={() => switchTo('join')}>Зарегистрироваться сотрудником компании</button>}
          {mode !== 'register' && cfg?.signup_allowed && !cfg.first_run && <button type="button" className="btn-link" onClick={() => switchTo('register')}>Зарегистрировать новую организацию</button>}
        </div>
        {mode === 'login' && cfg && !cfg.join_allowed && !cfg.first_run &&
          <p className="muted small" style={{ margin: 0 }}>Нет учётной записи? Попросите администратора компании прислать приглашение.</p>}
      </form>
    </div>
  )
}

// Почему вход не сохранился: адрес без HTTPS, а сервер просит хранить вход только для HTTPS.
function cookieProblem() {
  const http = location.protocol === 'http:'
  return http
    ? 'Сервер принял пароль, но браузер не сохранил вход: адрес открыт без HTTPS. Попросите администратора включить HTTPS на сервере или, для внутренней сети, задать HRA_COOKIE_SECURE=false.'
    : 'Сервер принял пароль, но браузер не сохранил вход. Разрешите cookie для этого адреса и попробуйте снова.'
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
    if (next !== repeat) { setError('Пароли не совпадают'); return }
    setBusy(true)
    setError('')
    try { await api.changePassword(current, next); onDone() } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <h1>{expired ? 'Срок действия пароля истёк' : forced ? 'Задайте свой пароль' : 'Смена пароля'}</h1>
        {expired
          ? <p className="muted">По правилам вашей организации пароль нужно периодически менять. Придумайте новый, чтобы продолжить.</p>
          : forced && <p className="muted">Администратор выдал временный пароль. Придумайте свой, чтобы продолжить.</p>}
        <label className="field">{forced && !expired ? 'Временный пароль' : 'Текущий пароль'}
          <input type="password" required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </label>
        <label className="field">Новый пароль
          <input type="password" required minLength={10} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" aria-describedby="pw-rules" />
          <span id="pw-rules" className="muted small">{rules ? rules.charAt(0).toUpperCase() + rules.slice(1) + '.' : 'Не короче 10 символов, буквы и цифры.'}</span>
        </label>
        <label className="field">Повторите новый пароль
          <input type="password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
        </label>
        {error && <p className="error-box" role="alert">{error}</p>}
        <div className="row">
          <button className="btn primary" disabled={busy}>Сохранить</button>
          {onCancel && <button type="button" className="btn" onClick={onCancel}>Отмена</button>}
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
      const u = await api.acceptInvite(token, { name, email, password })
      location.hash = '#/'
      onSignedIn(u)
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="auth">
      {missing
        ? <div className="auth-card stack"><div className="brand">AI-ассистент рекрутера</div><h1>Приглашение недействительно</h1>
            <p className="muted">{missing}</p>
            <button className="btn-link" onClick={() => { location.hash = '#/'; location.reload() }}>Ко входу</button></div>
        : <form className="auth-card stack" onSubmit={submit}>
            <div>
              <div className="brand">AI-ассистент рекрутера</div>
              <h1>{info ? `Приглашение: ${info.organization_name}` : 'Приглашение…'}</h1>
              {info && <p className="muted">Роль: {info.role === 'admin' ? 'владелец' : 'рекрутер'}. Задайте имя и пароль — и сразу начнёте работать.</p>}
            </div>
            <label className="field">Ваше имя
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </label>
            <label className="field">Email
              <input type="email" required readOnly={!!info?.email} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
            </label>
            <label className="field">Пароль
              <input type="password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <p className="muted small">{info?.password_rules ? info.password_rules.charAt(0).toUpperCase() + info.password_rules.slice(1) + '.' : 'Не короче 10 символов, буквы и цифры.'}</p>
            {error && <p className="error-box" role="alert">{error}</p>}
            <button className="btn primary" disabled={busy || !info}>{busy ? 'Подождите…' : 'Присоединиться'}</button>
          </form>}
    </div>
  )
}

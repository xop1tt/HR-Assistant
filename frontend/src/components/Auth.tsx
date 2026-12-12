import { useEffect, useState } from 'react'
import { api } from '../api'
import type { User } from '../types'

export function AuthScreen({ onSignedIn, notice }: { onSignedIn: (u: User) => void; notice?: string }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [cfg, setCfg] = useState<{ signup_allowed: boolean; first_run: boolean; local_mode?: boolean } | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [organization, setOrganization] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api.authConfig().then((c) => { setCfg(c); if (c.first_run) setMode('register') }).catch(() => {})
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const u = mode === 'login'
        ? await api.login(email, password)
        : await api.register({ organization, name, email, password })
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

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">AI-ассистент рекрутера</div>
          <h1>{mode === 'login' ? 'Вход' : cfg?.first_run ? 'Первый запуск: создайте организацию' : 'Регистрация организации'}</h1>
        </div>
        {notice && mode === 'login' && <p className="notice n-warn" role="status">{notice}</p>}
        {mode === 'register' && <>
          <label className="field">Название компании
            <input required value={organization} onChange={(e) => setOrganization(e.target.value)} autoComplete="organization" />
          </label>
          <label className="field">Ваше имя
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
        </>}
        <label className="field">Email
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        <label className="field">Пароль
          <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 10 : undefined} />
        </label>
        {mode === 'register' && <p className="muted small">Не короче 10 символов, буквы и цифры. Вы станете администратором организации.</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
        <button className="btn primary" disabled={busy}>{busy ? 'Подождите…' : mode === 'login' ? 'Войти' : 'Создать и войти'}</button>
        {cfg?.signup_allowed && !cfg.first_run && (
          <button type="button" className="btn-link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError('') }}>
            {mode === 'login' ? 'Зарегистрировать организацию' : 'У меня уже есть аккаунт'}
          </button>
        )}
      </form>
    </div>
  )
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

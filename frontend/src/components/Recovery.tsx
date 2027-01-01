import { LOCALE, tr } from '../i18n'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { ResetInfo, User } from '../types'
import { RadioCard } from './SettingsUI'
import { CodeStep, needsCode } from './TwoFactor'

// «Не могу войти» на сервере компании: запрос с экрана входа, новый пароль по ссылке и выдача ссылки владельцем.

type Way = 'email' | 'owner'

/** Запрос с экрана входа. Ответ сервера одинаков для любого адреса, поэтому и здесь не говорим, нашёлся ли он. */
export function Forgot({ mail, email: typed, onBack }: { mail: boolean; email: string; onBack: () => void }) {
  const [email, setEmail] = useState(typed)
  const [way, setWay] = useState<Way>(mail ? 'email' : 'owner')
  const [lost, setLost] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try { await api.forgot({ email: email.trim(), way, lost_second_step: way === 'owner' && lost }); setSent(true) } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  if (sent) {
    return (
      <div className="auth">
        <div className="auth-card stack">
          <div><div className="brand">{tr('AI-ассистент рекрутера')}</div><h1>{way === 'email' ? tr('Проверьте почту') : tr('Заявка отправлена')}</h1></div>
          {way === 'email'
            ? <p style={{ margin: 0 }}>{tr`Если ${email.trim()} есть в программе, через пару минут придёт письмо со ссылкой. Она действует 30 минут. Не пришло — загляните в «Спам» или отправьте заявку владельцу.`}</p>
            : <p style={{ margin: 0 }}>{tr`Если ${email.trim()} есть в программе, владелец увидит заявку. Напишите ему и сами: он убедится, что это вы, и пришлёт одноразовую ссылку.`}</p>}
          <button type="button" className="btn primary" onClick={onBack}>{tr('Ко входу')}</button>
        </div>
      </div>
    )
  }
  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">{tr('AI-ассистент рекрутера')}</div>
          <h1>{tr('Не могу войти')}</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>{tr('Логин — ваша рабочая почта. Пароль зададите новый.')}</p>
        </div>
        <label className="field">{tr('Рабочий email')}
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        {mail && <div className="stack-s" role="radiogroup" aria-label={tr('Как вернуть доступ')}>
          <RadioCard name="way" title={tr('Ссылка на почту')} hint={tr('Придёт сразу, помощь не нужна.')} checked={way === 'email'} onSelect={() => setWay('email')} />
          <RadioCard name="way" title={tr('Заявка владельцу')} hint={tr('Если нет доступа к почте или потерян телефон с кодами.')} checked={way === 'owner'} onSelect={() => setWay('owner')} />
        </div>}
        {way === 'owner' && <label className="check"><input type="checkbox" checked={lost} onChange={(e) => setLost(e.target.checked)} />{tr('Телефон с кодами и резервные коды тоже потеряны')}</label>}
        {error && <p className="error-box" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>{busy ? tr('Подождите…') : way === 'email' ? tr('Прислать ссылку') : tr('Отправить заявку')}</button>
        {way === 'owner' && <p className="muted small" style={{ margin: 0 }}>{tr('Вы и есть единственный владелец? Ссылку выдаст тот, кто обслуживает сервер.')}</p>}
        <div className="auth-links"><button type="button" className="btn-link" onClick={onBack}>{tr('Ко входу')}</button></div>
      </form>
    </div>
  )
}

/** Поля нового пароля: общие для ссылки и для Windows Hello. */
export function NewPassword({ info, password, onPassword, repeat, onRepeat }: {
  info: ResetInfo | null; password: string; onPassword: (v: string) => void; repeat: string; onRepeat: (v: string) => void
}) {
  return <>
    {/* Скрытое поле логина: менеджер паролей сохранит новый пароль к нужной записи. */}
    <input type="text" value={info?.email ?? ''} readOnly hidden autoComplete="username" />
    <label className="field">{tr('Новый пароль')}
      <input type="password" required minLength={10} value={password} onChange={(e) => onPassword(e.target.value)} autoComplete="new-password" aria-describedby="reset-rules" />
      <span id="reset-rules" className="muted small">{info ? `${info.password_rules.charAt(0).toUpperCase() + info.password_rules.slice(1)}.` : tr('Загрузка…')}</span>
    </label>
    <label className="field">{tr('Повторите новый пароль')}
      <input type="password" required value={repeat} onChange={(e) => onRepeat(e.target.value)} autoComplete="new-password" />
    </label>
  </>
}

/** Новый пароль по ссылке #/reset/<токен> — и сразу вход. */
export function ResetScreen({ token, onSignedIn }: { token: string; onSignedIn: (u: User) => void }) {
  const [info, setInfo] = useState<ResetInfo | null>(null)
  const [missing, setMissing] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [codeStep, setCodeStep] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api.resetInfo(token).then(setInfo).catch((e) => setMissing((e as Error).message)) }, [token])
  const save = async (code = '') => {
    setBusy(true); setError('')
    try {
      const user = await api.resetPassword({ token, new_password: password, ...(code && { code }) })
      location.hash = '#/'
      onSignedIn(user)
    } catch (err) {
      if (needsCode(err)) setCodeStep(true)
      else setError((err as Error).message)
    } finally { setBusy(false) }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (password !== repeat) { setError(tr('Пароли не совпадают')); return }
    await save()
  }
  if (codeStep) return <CodeStep busy={busy} error={error} onCode={save} onBack={() => { setCodeStep(false); setError('') }} />
  if (missing) {
    return (
      <div className="auth">
        <div className="auth-card stack"><div className="brand">{tr('AI-ассистент рекрутера')}</div><h1>{tr('Ссылка не работает')}</h1>
          <p className="muted" style={{ margin: 0 }}>{missing}</p>
          <button type="button" className="btn-link" onClick={() => { location.hash = '#/'; location.reload() }}>{tr('Ко входу')}</button></div>
      </div>
    )
  }
  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">{tr('AI-ассистент рекрутера')}</div>
          <h1>{tr('Новый пароль')}</h1>
          {info && <p className="muted" style={{ margin: '6px 0 0' }}>{tr`Ваш логин: ${info.email} · ${info.organization_name}`}</p>}
        </div>
        <NewPassword info={info} password={password} onPassword={setPassword} repeat={repeat} onRepeat={setRepeat} />
        {info?.second_step && <p className="muted small" style={{ margin: 0 }}>{tr('Дальше понадобится код из приложения или резервный: двухфакторный вход остаётся включённым.')}</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy || !info}>{busy ? tr('Подождите…') : tr('Сохранить и войти')}</button>
      </form>
    </div>
  )
}

/** Владелец: кто просит вернуть доступ. */
export function AccessRequests({ users, onIssue, onDecline }: { users: User[]; onIssue: (u: User) => void; onDecline: (u: User) => void }) {
  if (!users.length) return null
  return (
    <section className="stack-s" aria-label={tr('Просят вернуть доступ')}>
      <h2>{tr`Просят вернуть доступ · ${users.length}`}</h2>
      <table className="users">
        <tbody>{users.map((u) => (
          <tr key={u.id}>
            <td><div className="b">{u.name || u.email}</div>
              <div className="muted small">{u.email} · {new Date(u.access_requested_at ?? '').toLocaleString(LOCALE, { dateStyle: 'short', timeStyle: 'short' })}</div>
              {u.access_lost_second_step && u.two_factor && <div className="small">{tr('Пишет, что потеряны и телефон, и резервные коды.')}</div>}</td>
            <td><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <button type="button" className="btn sm primary" onClick={() => onIssue(u)}>{tr('Выдать ссылку')}</button>
              <button type="button" className="btn sm" onClick={() => onDecline(u)}>{tr('Отклонить')}</button>
            </div></td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  )
}

/** Владелец выдаёт ссылку. Сам пароль он не узнаёт; второй шаг снимается, только если отметить это здесь. */
export function IssueLink({ user, onIssued, onClose }: { user: User; onIssued: () => void; onClose: () => void }) {
  const [second, setSecond] = useState(false)
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      const result = await api.issueResetLink(user.id, second)
      setLink(`${location.origin}${location.pathname}#/reset/${result.token}`)
      onIssued()
    } catch (err) { setError((err as Error).message) }
  }
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true) } catch { /* буфер недоступен */ } }
  const who = user.name || user.email
  return (
    <section className="notice n-info stack-s" aria-label={tr`Ссылка для ${who}`}>
      <b>{tr`Новый пароль для ${who}`}</b>
      {link ? <>
        <div>{tr('Передайте ссылку лично: кто её откроет, тот и войдёт. Она действует 3 часа, срабатывает один раз и больше показана не будет.')}</div>
        <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
          <input readOnly aria-label={tr('Ссылка для нового пароля')} value={link} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={copy}>{copied ? tr('Скопировано') : tr('Копировать')}</button>
          <button type="button" className="btn" onClick={onClose}>{tr('Готово')}</button>
        </div>
      </> : <form className="stack-s" onSubmit={create}>
        <div>{tr('Сначала убедитесь, что просит именно этот человек: позвоните или подойдите лично. Он сам придумает пароль, вы его не увидите.')}</div>
        {user.two_factor && <label className="check"><input type="checkbox" checked={second} onChange={(e) => setSecond(e.target.checked)} />{tr('Снять и двухфакторный вход: телефон и резервные коды потеряны')}</label>}
        <div className="row">
          <button type="submit" className="btn primary">{tr('Создать ссылку для пароля')}</button>
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
        </div>
      </form>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </section>
  )
}

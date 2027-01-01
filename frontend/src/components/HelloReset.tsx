import { tr } from '../i18n'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { desktopCommand, useDesktop } from '../desktop'
import type { RecoveryResult, ResetInfo } from '../types'
import { Icon } from './Icon'
import { NewPassword } from './Recovery'
import { CodeStep, needsCode } from './TwoFactor'

// Забыты логин, пароль и код восстановления на этом компьютере: хозяина подтверждает Windows Hello.

/** Кнопка на экране восстановления. Нет Windows Hello (браузер, старая программа) — нет и кнопки. */
export function HelloButton({ onPassed }: { onPassed: (token: string) => void }) {
  const desktop = useDesktop()
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    window.__hraDesktopHello = ({ token, error: reason }) => {
      setWaiting(false); setError(reason)
      if (token) onPassed(token)
    }
    return () => { delete window.__hraDesktopHello }
  }, [onPassed])
  if (!desktop?.hello) return null
  const start = async () => {
    setWaiting(true); setError('')
    const refused = await desktopCommand('hello')
    if (refused) { setWaiting(false); setError(refused) }
  }
  return (
    <div className="stack-s">
      <p className="muted small" style={{ margin: 0 }}>{tr('Не помните логин или потеряли код? Подтвердите, что это ваш компьютер: ПИН-кодом, лицом или отпечатком.')}</p>
      <button type="button" className="btn" disabled={waiting} onClick={start}><Icon name="lock" />{waiting ? tr('Ответьте в окне Windows…') : tr('Подтвердить через Windows Hello')}</button>
      {error && <p className="error-box" role="alert">{error}</p>}
    </div>
  )
}

/** Windows Hello пройден: показываем логин и просим новый пароль. */
export function HelloReset({ token, onDone, onBack }: { token: string; onDone: (r: RecoveryResult) => void; onBack: () => void }) {
  const [info, setInfo] = useState<ResetInfo | null>(null)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [lost, setLost] = useState(false)
  const [codeStep, setCodeStep] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api.resetInfo(token).then(setInfo).catch((e) => setError((e as Error).message)) }, [token])
  const save = async (code = '') => {
    setBusy(true); setError('')
    try { onDone(await api.localReset({ token, new_password: password, drop_second_step: lost, ...(code && { code }) })) } catch (err) {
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
  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">{tr('AI-ассистент рекрутера')}</div>
          <h1>{tr('Новый пароль')}</h1>
          {info && <p className="muted" style={{ margin: '6px 0 0' }}>{tr('Ваш логин:')} <b>{info.email}</b></p>}
        </div>
        <NewPassword info={info} password={password} onPassword={setPassword} repeat={repeat} onRepeat={setRepeat} />
        {info?.second_step && <div className="stack-s">
          <label className="check"><input type="checkbox" checked={lost} onChange={(e) => setLost(e.target.checked)} />{tr('Телефон с кодами и резервные коды тоже потеряны')}</label>
          <p className="muted small" style={{ margin: 0 }}>{lost
            ? tr('Двухфакторный вход выключится. Включить его снова можно в «Настройки → Учётная запись».')
            : tr('Дальше понадобится код из приложения или резервный: двухфакторный вход остаётся включённым.')}</p>
        </div>}
        {error && <p className="error-box" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy || !info}>{busy ? tr('Подождите…') : tr('Сохранить и войти')}</button>
        <div className="auth-links"><button type="button" className="btn-link" onClick={onBack}>{tr('Ко входу')}</button></div>
      </form>
    </div>
  )
}

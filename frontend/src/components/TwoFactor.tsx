import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { HELP } from '../help'
import { useEffect, useState } from 'react'
import { api, ApiError, CODE_REQUIRED } from '../api'
import type { TwoFactorSetup, TwoFactorStatus, User } from '../types'
import { Icon } from './Icon'
import { KeepButtons } from './KeepSecret'
import { SetRow } from './SettingsUI'

// Двухфакторный вход: шаг с кодом на экране входа и строка в «Настройки → Учётная запись».

/** Пароль принят, но сервер ждёт код из приложения. */
export const needsCode = (e: unknown) => e instanceof ApiError && e.status === CODE_REQUIRED

// Стабильная функция: React вызывает её один раз, когда поле появилось, и не трогает фокус при вводе.
const focusOnce = (x: HTMLInputElement | null) => x?.focus()

/** Поле кода: цифры из приложения или, если телефона нет, один из резервных кодов. */
function CodeField({ value, onChange, backup, label }: { value: string; onChange: (v: string) => void; backup: boolean; label?: string }) {
  return (
    <label className="field">{label ?? (backup ? tr('Резервный код') : tr('Код из приложения'))}
      {/* key: при смене вида поля браузер предлагает подходящую подстановку, а фокус встаёт в новое поле. */}
      <input key={backup ? 'backup' : 'app'} className="code-input" required data-autofocus value={value} onChange={(e) => onChange(e.target.value)}
        autoComplete={backup ? 'off' : 'one-time-code'} inputMode={backup ? 'text' : 'numeric'} spellCheck={false} maxLength={backup ? 16 : 8}
        placeholder={backup ? 'XXXXX-XXXXX' : '000 000'} ref={focusOnce} />
    </label>
  )
}
/** Второй шаг входа. Пароль помнит экран входа: сюда он не передаётся. */
export function CodeStep({ busy, error, onCode, onBack }: { busy: boolean; error: string; onCode: (code: string) => void; onBack: () => void }) {
  const [code, setCode] = useState('')
  const [backup, setBackup] = useState(false)
  const swap = () => { setBackup(!backup); setCode('') }
  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={(e) => { e.preventDefault(); onCode(code.trim()) }}>
        <div>
          <div className="brand">{tr('AI-ассистент рекрутера')}</div>
          <h1>{tr('Подтвердите вход')}</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>{backup
            ? tr('Введите один из резервных кодов, которые вы сохранили при настройке. Каждый работает один раз.')
            : tr('Откройте приложение с кодами на телефоне и введите 6 цифр для HR Assistant.')}</p>
        </div>
        <CodeField value={code} onChange={setCode} backup={backup} />
        {error && <p className="error-box" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>{busy ? tr('Подождите…') : tr('Подтвердить')}</button>
        <div className="auth-links">
          <button type="button" className="btn-link" onClick={swap}>{backup ? tr('Ввести код из приложения') : tr('Нет телефона? Резервный код')}</button>
          <button type="button" className="btn-link" onClick={onBack}>{tr('Назад')}</button>
        </div>
      </form>
    </div>
  )
}

function BackupCodes({ codes, login, onDone }: { codes: string[]; login: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false)
  const list = codes.join('\r\n')
  return (
    <div className="stack">
      <p style={{ margin: 0 }}>{tr('Если телефон потеряется, войти можно будет с одним из этих кодов. Каждый работает один раз. Сохраните их не на телефоне: в менеджере паролей или на бумаге.')}</p>
      <ul className="backup-codes" aria-label={tr('Резервные коды')}>{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <KeepButtons value={list} fileName={tr('Резервные коды HR Assistant.txt')}
        file={tr`AI-ассистент рекрутера — резервные коды для входа\r\n\r\nЛогин: ${login}\r\n\r\n${list}\r\n\r\n` + tr('Каждый код работает один раз. Новые коды отменяют старые.\r\n')} />
      <p className="muted small" style={{ margin: 0 }}>{tr('Коды показываются один раз.')}</p>
      <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{tr('Я сохранил(а) коды в надёжном месте')}</label>
      <div><button type="button" className="btn primary" disabled={!saved} onClick={onDone}>{tr('Готово')}</button></div>
    </div>
  )
}

type Action = 'setup' | 'codes' | 'off'
const TITLES: Record<Action, string> = { setup: tr('Продолжить'), codes: tr('Выпустить новые коды'), off: tr('Выключить') }

/** Пароль, а если второй шаг уже включён — ещё и код: подтверждает, что настройку меняет сам человек. */
function Confirm({ action, withCode, busy, onConfirm, onCancel }: {
  action: Action; withCode: boolean; busy: boolean; onConfirm: (password: string, code: string) => void; onCancel: () => void
}) {
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  return (
    <form className="stack two-factor-form" onSubmit={(e) => { e.preventDefault(); onConfirm(password, code.trim()) }}>
      <label className="field">{tr('Текущий пароль')}
        <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" ref={focusOnce} />
      </label>
      {withCode && <label className="field">{tr('Код из приложения или резервный')}
        <input className="code-input" required value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" spellCheck={false} maxLength={16} />
      </label>}
      <div className="row">
        <button type="submit" className={action === 'off' ? 'btn danger' : 'btn primary'} disabled={busy}>{busy ? tr('Подождите…') : TITLES[action]}</button>
        <button type="button" className="btn" onClick={onCancel}>{tr('Отмена')}</button>
      </div>
    </form>
  )
}

function Scan({ setup, busy, onCode, onCancel }: { setup: TwoFactorSetup; busy: boolean; onCode: (code: string) => void; onCancel: () => void }) {
  const [code, setCode] = useState('')
  return (
    <form className="two-factor-scan" onSubmit={(e) => { e.preventDefault(); onCode(code.trim()) }}>
      <img src={setup.qr} alt={tr('QR-код для приложения с кодами')} width={196} height={196} />
      <div className="stack">
        <ol className="two-factor-steps">
          <li>{tr('Откройте на телефоне приложение с кодами: «Пароли» на iPhone, Google или Microsoft Authenticator, 1Password или любое похожее.')}</li>
          <li>{tr('Добавьте в нём новый вход и наведите камеру на QR-код.')}</li>
          <li>{tr('Введите 6 цифр, которые появились в приложении.')}</li>
        </ol>
        <details className="small"><summary>{tr('Камера не читает? Введите ключ вручную')}</summary>
          <code className="two-factor-key">{setup.secret.match(/.{4}/g)?.join(' ')}</code>
        </details>
        <CodeField value={code} onChange={setCode} backup={false} />
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy}>{busy ? tr('Подождите…') : tr('Включить')}</button>
          <button type="button" className="btn" onClick={onCancel}>{tr('Отмена')}</button>
        </div>
      </div>
    </form>
  )
}

/** Строка «Двухфакторный вход» в учётной записи. */
export function TwoFactorRow({ user, onUser }: { user: User; onUser: (u: User) => void }) {
  const [state, setState] = useState<TwoFactorStatus | null>(null)
  const [action, setAction] = useState<Action | null>(null)
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null)
  const [codes, setCodes] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => api.twoFactor().then(setState).catch((e) => setError((e as Error).message))
  useEffect(() => { inBackground(load()) }, [])

  const reset = () => { setAction(null); setSetup(null); setError('') }
  const open = (a: Action) => { reset(); setAction(a) }
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const confirm = (password: string, code: string) => run(async () => {
    if (action === 'setup') setSetup(await api.setupTwoFactor(password, code))
    else if (action === 'codes') { setCodes((await api.newBackupCodes(password, code)).backup_codes); setAction(null) }
    else { setState(await api.disableTwoFactor(password, code)); reset(); onUser({ ...user, two_factor: false }) }
  })
  const enable = (code: string) => run(async () => {
    setCodes((await api.enableTwoFactor(code)).backup_codes)
    reset(); onUser({ ...user, two_factor: true })
  })
  const done = () => { setCodes([]); inBackground(load()) }

  const on = Boolean(state?.enabled)
  const left = state?.backup_codes_left ?? 0
  const hint = !state ? tr('Загрузка…')
    : on ? tr`Включён ${new Date(state.enabled_at ?? '').toLocaleDateString(LOCALE)}. Резервных кодов осталось: ${left}.`
      : state.available ? tr('Выключен. После пароля программа будет спрашивать код с вашего телефона.')
        : tr('Включить пока нельзя: на сервере не задан HRA_SECRET_KEY. Его задаёт тот, кто устанавливал сервер.')
  return (
    <SetRow anchor="two-factor" title={tr('Двухфакторный вход')} hint={hint} info={HELP.twoFactor} stack>
      {codes.length > 0 ? <BackupCodes codes={codes} login={user.email} onDone={done} />
        : setup ? <Scan setup={setup} busy={busy} onCode={enable} onCancel={reset} />
          : action ? <Confirm key={action} action={action} withCode={on} busy={busy} onConfirm={confirm} onCancel={reset} />
            : state && <>
              {on && left < 3 && <p className="notice n-warn" style={{ margin: 0 }}>{tr('Резервные коды заканчиваются. Выпустите новые, чтобы не остаться без входа, если телефон потеряется.')}</p>}
              <div className="row">{on ? <>
                <button type="button" className="btn" onClick={() => open('codes')}><Icon name="refresh" />{tr('Новые резервные коды')}</button>
                <button type="button" className="btn" onClick={() => open('setup')}><Icon name="lock" />{tr('Сменить телефон')}</button>
                <button type="button" className="btn danger" onClick={() => open('off')}>{tr('Выключить')}</button>
              </> : <button type="button" className="btn" disabled={!state.available} onClick={() => open('setup')}><Icon name="lock" />{tr('Включить')}</button>}</div>
            </>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </SetRow>
  )
}

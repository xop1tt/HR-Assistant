import { useEffect, useState } from 'react'
import { api } from '../api'
import type { SecurityPolicy, SignupMode } from '../types'
import { Sheet } from './Overlay'
import { SetGroup, SetRow } from './SettingsUI'

// Политика безопасности организации. Значения выбираются из списков, чтобы не выйти за допустимые границы сервера.
const IDLE = [{ v: 0, l: 'Не выходить' }, { v: 15, l: '15 минут' }, { v: 30, l: '30 минут' }, { v: 60, l: '1 час' },
  { v: 120, l: '2 часа' }, { v: 240, l: '4 часа' }, { v: 480, l: '8 часов' }]
const CLASSES = [{ v: 2, l: 'Буквы и цифры или символы' }, { v: 3, l: '3 группы из 4' }, { v: 4, l: 'Все 4 группы' }]
const MAX_AGE = [{ v: 0, l: 'Без срока' }, { v: 90, l: '90 дней' }, { v: 180, l: '180 дней' }, { v: 365, l: '1 год' }]

const SIGNUP: { v: SignupMode; l: string; hint: string }[] = [
  { v: 'off', l: 'Только по приглашению', hint: 'Новых сотрудников добавляет владелец: ссылкой-приглашением или с временным паролем.' },
  { v: 'approval', l: 'Сами, после одобрения владельцем', hint: 'Сотрудник заполняет форму на экране входа. Войти он сможет, когда владелец одобрит заявку в разделе «Пользователи».' },
  { v: 'open', l: 'Сами, сразу', hint: 'Сотрудник с рабочей почтой из списка доменов регистрируется и сразу входит с ролью «Рекрутер».' },
]

type Draft = Pick<SecurityPolicy, 'idle_minutes' | 'password_min_length' | 'password_classes' | 'password_max_age_days' | 'signup_mode'> & { domains: string }

const toDraft = (p: SecurityPolicy): Draft => ({
  idle_minutes: p.idle_minutes, password_min_length: p.password_min_length, password_classes: p.password_classes,
  password_max_age_days: p.password_max_age_days, signup_mode: p.signup_mode, domains: p.signup_domains.join(', '),
})
// Домены через запятую, пробел или с новой строки; сервер проверит и приведёт к единому виду.
const parseDomains = (text: string) => text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)

// В списке должно быть и значение, заданное раньше через API, иначе select покажет чужое.
const withCurrent = (list: { v: number; l: string }[], v: number, unit: string) =>
  list.some((x) => x.v === v) ? list : [...list, { v, l: `${v} ${unit}` }].sort((a, b) => a.v - b.v)

export function SecuritySettings({ onClose }: { onClose: () => void }) {
  const [policy, setPolicy] = useState<SecurityPolicy | null>(null)
  const [d, setD] = useState<Draft | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { api.security().then((p) => { setPolicy(p); setD(toDraft(p)) }).catch((e) => setError((e as Error).message)) }, [])
  const set = (patch: Partial<Draft>) => { setD((x) => (x ? { ...x, ...patch } : x)); setSaved(false) }
  const base = policy && toDraft(policy)
  const dirty = !!base && !!d && (Object.keys(d) as (keyof Draft)[]).some((k) =>
    k === 'domains' ? parseDomains(d.domains).join(',') !== parseDomains(base.domains).join(',') : d[k] !== base[k])
  const lenOk = !!d && d.password_min_length >= 10 && d.password_min_length <= 64

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!d || !lenOk) return
    setBusy(true); setError('')
    try {
      const p = await api.updateSecurity({ idle_minutes: d.idle_minutes, password_min_length: d.password_min_length,
        password_classes: d.password_classes, password_max_age_days: d.password_max_age_days,
        signup_mode: d.signup_mode, signup_domains: parseDomains(d.domains) })
      setPolicy(p); setD(toDraft(p)); setSaved(true)
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <Sheet title="Безопасность" onClose={onClose}
      foot={<>
        {saved && <span className="tag-good-fg small" role="status">Сохранено</span>}
        <button className="btn primary" form="security-policy" disabled={busy || !dirty || !lenOk}>{busy ? 'Сохраняю…' : 'Сохранить'}</button>
      </>}>
      {!d ? <p className="muted">{error || 'Загрузка…'}</p> : <form id="security-policy" onSubmit={save}>
        <SetGroup title="Сеансы входа" note="Завершить сеансы сотрудника можно в разделе «Пользователи», свои — в «Учётной записи».">
          <SetRow title="Выход при бездействии" labelFor="sec-idle" hint={<>Если человек столько времени ничего не делает в программе, вход закрывается и нужно войти снова.
            Фоновое обновление экрана действием не считается. Сеанс в любом случае длится не больше {policy?.session_hours} ч (настройка сервера).</>}>
            <select id="sec-idle" value={d.idle_minutes} onChange={(e) => set({ idle_minutes: Number(e.target.value) })}>
              {withCurrent(IDLE, d.idle_minutes, 'мин').map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
        </SetGroup>

        <SetGroup title="Пароли" note="Требования к составу и длине проверяются, когда пароль задают или меняют. Уже действующие пароли продолжают работать до смены.">
          <SetRow title="Минимальная длина" hint="От 10 до 64 символов." labelFor="sec-len">
            <input id="sec-len" type="number" min={10} max={64} required value={d.password_min_length} style={{ width: 120 }}
              onChange={(e) => set({ password_min_length: Number(e.target.value) })} />
          </SetRow>
          <SetRow title="Состав пароля" hint="Группы: строчные буквы, прописные буквы, цифры, прочие символы." labelFor="sec-classes">
            <select id="sec-classes" value={d.password_classes} onChange={(e) => set({ password_classes: Number(e.target.value) })}>
              {CLASSES.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
          <SetRow title="Срок действия пароля" hint="Когда срок выйдет, при следующем входе программа попросит придумать новый пароль." labelFor="sec-age">
            <select id="sec-age" value={d.password_max_age_days} onChange={(e) => set({ password_max_age_days: Number(e.target.value) })}>
              {withCurrent(MAX_AGE, d.password_max_age_days, 'дн.').map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
        </SetGroup>

        <SetGroup title="Регистрация сотрудников" note="Каждая регистрация, одобрение и отказ записываются в журнал действий. Пароль сотрудника проверяется по правилам выше.">
          <SetRow title="Кто может создать учётную запись" hint={SIGNUP.find((x) => x.v === d.signup_mode)?.hint} labelFor="sec-signup">
            <select id="sec-signup" value={d.signup_mode} onChange={(e) => set({ signup_mode: e.target.value as SignupMode })}>
              {SIGNUP.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
          {d.signup_mode !== 'off' && <SetRow title="Домены рабочей почты" labelFor="sec-domains" hint={<>Регистрироваться смогут только адреса на этих доменах, через запятую. Если оставить пустым,
            любой адрес подойдёт, но только пока на сервере одна организация.</>}>
            <input id="sec-domains" className="srow-input" value={d.domains} placeholder="company.ru, company.com" onChange={(e) => set({ domains: e.target.value })} />
          </SetRow>}
        </SetGroup>
        {error && <p className="error-box" role="alert">{error}</p>}
      </form>}
    </Sheet>
  )
}

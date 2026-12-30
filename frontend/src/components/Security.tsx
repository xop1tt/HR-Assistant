import { inBackground } from '../inBackground'
import { tr } from '../i18n'
import { HELP } from '../help'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { SecurityPolicy, SignupMode } from '../types'
import { Sheet } from './Overlay'
import { SetGroup, SetRow } from './SettingsUI'
import { useUnsaved } from './Unsaved'

// Политика безопасности организации. Значения выбираются из списков, чтобы не выйти за допустимые границы сервера.
const IDLE = [{ v: 0, l: tr('Не выходить') }, { v: 15, l: tr('15 минут') }, { v: 30, l: tr('30 минут') }, { v: 60, l: tr('1 час') },
  { v: 120, l: tr('2 часа') }, { v: 240, l: tr('4 часа') }, { v: 480, l: tr('8 часов') }]
const CLASSES = [{ v: 2, l: tr('Буквы и цифры или символы') }, { v: 3, l: tr('3 группы из 4') }, { v: 4, l: tr('Все 4 группы') }]
const MAX_AGE = [{ v: 0, l: tr('Без срока') }, { v: 90, l: tr('90 дней') }, { v: 180, l: tr('180 дней') }, { v: 365, l: tr('1 год') }]

const SIGNUP: { v: SignupMode; l: string; hint: string }[] = [
  { v: 'off', l: tr('Только по приглашению'), hint: tr('Новых сотрудников добавляет владелец: ссылкой-приглашением или с временным паролем.') },
  { v: 'approval', l: tr('Сами, после одобрения владельцем'), hint: tr('Сотрудник заполняет форму на экране входа. Войти он сможет, когда владелец одобрит заявку в разделе «Пользователи».') },
  { v: 'open', l: tr('Сами, сразу'), hint: tr('Сотрудник с рабочей почтой из списка доменов регистрируется и сразу входит с ролью «Рекрутер».') },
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
  list.some((x) => x.v === v) ? list : [...list, { v, l: `${v} ${unit}` }].toSorted((a, b) => a.v - b.v)

export function SecuritySettings({ onClose }: { onClose: () => void }) {
  const [policy, setPolicy] = useState<SecurityPolicy | null>(null)
  const [d, setD] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { api.security().then((p) => { setPolicy(p); setD(toDraft(p)) }).catch((e) => setError((e as Error).message)) }, [])
  const set = (patch: Partial<Draft>) => { setD((x) => (x ? { ...x, ...patch } : x)) }
  const base = policy && toDraft(policy)
  const dirty = base !== null && d !== null && (Object.keys(d) as (keyof Draft)[]).some((k) =>
    k === 'domains' ? parseDomains(d.domains).join(',') !== parseDomains(base.domains).join(',') : d[k] !== base[k])
  const lenOk = d !== null && d.password_min_length >= 10 && d.password_min_length <= 64

  const saveAll = useUnsaved(dirty, async () => {
    if (!d) return
    if (!lenOk) throw new Error(tr('Минимальная длина пароля — от 10 до 64 символов.'))
    const saved = await api.updateSecurity({ idle_minutes: d.idle_minutes, password_min_length: d.password_min_length,
      password_classes: d.password_classes, password_max_age_days: d.password_max_age_days,
      signup_mode: d.signup_mode, signup_domains: parseDomains(d.domains) })
    setPolicy(saved); setD(toDraft(saved))
  }, () => setD(base))

  return (
    <Sheet title={tr('Безопасность')} onClose={onClose}>
      {!d ? <p className="muted">{error || tr('Загрузка…')}</p> : <form noValidate onSubmit={(e) => { e.preventDefault(); inBackground(saveAll()) }}>
        <SetGroup title={tr('Сеансы входа')}>
          <SetRow anchor="idle" title={tr('Выход при бездействии')} labelFor="sec-idle" hint={tr`В любом случае не дольше ${policy?.session_hours} ч.`} info={HELP.idle}>
            <select id="sec-idle" value={d.idle_minutes} onChange={(e) => set({ idle_minutes: Number(e.target.value) })}>
              {withCurrent(IDLE, d.idle_minutes, tr('мин')).map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
        </SetGroup>

        <SetGroup title={tr('Пароли')}>
          <SetRow anchor="pw-length" title={tr('Минимальная длина')} hint={tr('От 10 до 64 символов.')} labelFor="sec-len">
            <input id="sec-len" type="number" min={10} max={64} required value={d.password_min_length} style={{ width: 120 }}
              onChange={(e) => set({ password_min_length: Number(e.target.value) })} />
          </SetRow>
          <SetRow anchor="pw-classes" title={tr('Состав пароля')} info={HELP.pwClasses} labelFor="sec-classes">
            <select id="sec-classes" value={d.password_classes} onChange={(e) => set({ password_classes: Number(e.target.value) })}>
              {CLASSES.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
          <SetRow anchor="pw-age" title={tr('Срок действия пароля')} info={HELP.pwAge} labelFor="sec-age">
            <select id="sec-age" value={d.password_max_age_days} onChange={(e) => set({ password_max_age_days: Number(e.target.value) })}>
              {withCurrent(MAX_AGE, d.password_max_age_days, tr('дн.')).map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
        </SetGroup>

        <SetGroup title={tr('Регистрация сотрудников')}>
          <SetRow anchor="signup" title={tr('Кто может создать учётную запись')} hint={SIGNUP.find((x) => x.v === d.signup_mode)?.hint} info={HELP.signup} labelFor="sec-signup">
            <select id="sec-signup" value={d.signup_mode} onChange={(e) => set({ signup_mode: e.target.value as SignupMode })}>
              {SIGNUP.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
            </select>
          </SetRow>
          {d.signup_mode !== 'off' && <SetRow anchor="domains" title={tr('Домены рабочей почты')} labelFor="sec-domains" hint={tr('Несколько — через запятую.')} info={HELP.domains}>
            <input id="sec-domains" className="srow-input" value={d.domains} placeholder="company.ru, company.com" onChange={(e) => set({ domains: e.target.value })} />
          </SetRow>}
        </SetGroup>
        <button type="submit" hidden />
      </form>}
    </Sheet>
  )
}

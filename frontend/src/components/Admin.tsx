import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { TableHead } from './TableHead'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useState } from 'react'
import { useLater } from '../later'
import { api } from '../api'
import { useUnsaved } from './Unsaved'
import type { Analytics, AuditEvent, Decision, Recommendation, User } from '../types'
import { plural, useLocal } from '../ui'
import { rub } from './AISettings'
import { REJECT_REASONS } from './RejectDialog'
import { Icon } from './Icon'
import { noop } from '../noop'

const REASON_LABEL: Record<string, string> = Object.fromEntries(REJECT_REASONS.map((r) => [r.id, r.label.toLowerCase()]))

const ACTIONS: Record<string, string> = {
  'auth.login': tr('Вход'), 'auth.password_change': tr('Смена пароля'), 'organization.create': tr('Создана организация'),
  'organization.update': tr('Изменены настройки'), 'user.create': tr('Добавлен пользователь'), 'user.update': tr('Изменён пользователь'),
  'vacancy.create': tr('Создана вакансия'), 'vacancy.update': tr('Изменена вакансия'), 'vacancy.delete': tr('Удалена вакансия'),
  'vacancy.reanalyze': tr('Повторный анализ'), 'vacancy.export': tr('Экспорт матрицы'), 'candidate.upload': tr('Загружены резюме'),
  'candidate.download': tr('Скачан файл резюме'), 'candidate.decision': tr('Решение по кандидату'), 'candidate.consent': tr('Согласие кандидата'),
  'candidate.export': tr('Выгрузка данных кандидата'), 'candidate.delete': tr('Удалён кандидат'), 'candidate.reanalyze': tr('Повторный анализ'),
  'ai.settings': tr('Изменены настройки ИИ'), 'ai.provider_add': tr('Добавлен провайдер ИИ'), 'ai.provider_update': tr('Изменён провайдер ИИ'),
  'ai.provider_delete': tr('Удалён провайдер ИИ'), 'candidate.second_opinion': tr('Второе мнение ИИ'), 'vacancy.summary': tr('Сводка ИИ по вакансии'),
  'user.invite': tr('Создано приглашение'), 'user.invite_accept': tr('Принято приглашение'), 'user.invite_revoke': tr('Отозвано приглашение'),
  'org.import': tr('Импорт данных'), 'org.transfer': tr('Перенос данных на сервер'), 'user.background': tr('Изменён фон интерфейса'),
  'candidate.view': tr('Просмотр карточки кандидата'), 'auth.logout_all': tr('Выход на всех устройствах'),
  'auth.password_expired': tr('Истёк срок пароля'), 'user.sessions_end': tr('Завершены сеансы пользователя'),
  'organization.security': tr('Изменена политика безопасности'), 'audit.export': tr('Выгрузка журнала'),
  'candidate.chat': tr('Вопрос ИИ по резюме'), 'candidate.chat_clear': tr('Очищен чат по резюме'), 'user.profile': tr('Изменена учётная запись'),
  'user.avatar': tr('Изменено фото'), 'auth.local_setup': tr('Настроена учётная запись'), 'auth.password_recover': tr('Пароль восстановлен по коду'),
  'auth.recovery_code': tr('Выпущен новый код восстановления'),
  'auth.2fa_enable': tr('Включён двухфакторный вход'), 'auth.2fa_disable': tr('Выключен двухфакторный вход'),
  'auth.2fa_backup_codes': tr('Выпущены новые резервные коды'), 'auth.2fa_backup_used': tr('Вход с резервным кодом'),
  'auth.reset_mail': tr('Письмо со ссылкой для нового пароля'), 'auth.password_reset': tr('Новый пароль по ссылке'), 'auth.hello': tr('Вход подтверждён через Windows Hello'),
  'auth.access_request': tr('Заявка «Не могу войти»'), 'user.reset_link': tr('Выдана ссылка для нового пароля'),
  'user.access_decline': tr('Отклонена заявка «Не могу войти»'),
  'auth.2fa_failed': tr('Неверный код двухфакторного входа'), 'user.2fa_reset': tr('Сброшен двухфакторный вход сотрудника'),
}

const PERIODS = [{ d: 7, l: tr('7 дней') }, { d: 30, l: tr('30 дней') }, { d: 90, l: tr('90 дней') }, { d: 365, l: tr('Год') }, { d: 0, l: tr('Всё время') }]
const RECS: { id: Recommendation; label: string }[] = [
  { id: 'good', label: tr('ИИ: рекомендован') }, { id: 'mid', label: tr('ИИ: под вопросом') }, { id: 'bad', label: tr('ИИ: не рекомендован') },
]
const DECS: { id: Decision; label: string }[] = [{ id: 'invite', label: tr('Интервью') }, { id: 'reserve', label: tr('Резерв') }, { id: 'reject', label: tr('Отказ') }]
const AGREE: Record<Recommendation, Decision> = { good: 'invite', mid: 'reserve', bad: 'reject' }

const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`)
const hours = (h: number | null) => h === null ? '—' : h < 48 ? tr`${h.toLocaleString(LOCALE)} ч` : tr`${Math.round(h / 24)} дн.`
const monthLabel = (m: string) => new Date(`${m}-01`).toLocaleString(LOCALE, { month: 'short' }).replace('.', '')

// Раздел «Отчёты»: аналитика найма. Журнал действий и срок хранения — в «Настройки → Журнал и хранение».
export function Reports({ me, vacancies, onOpenData }: { me: User; vacancies: { id: string; title: string }[]; onOpenData: () => void }) {
  const admin = me.role === 'admin'
  return (
    <div className="page">
      <div className="page-title">
        <div><h1>{tr('Отчёты')}</h1></div>
        {admin && <div className="page-actions"><button className="btn" onClick={onOpenData}><Icon name="shield" />{tr('Журнал и хранение резюме')}</button></div>}
      </div>
      <div className="panel-card body stack" style={{ padding: '18px 20px' }}><AnalyticsView admin={admin} vacancies={vacancies} /></div>
    </div>
  )
}

function AnalyticsView({ admin, vacancies }: { admin: boolean; vacancies: { id: string; title: string }[] }) {
  const [days, setDays] = useState(30)
  const [vid, setVid] = useState('')
  const [data, setData] = useState<Analytics | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setError('')
    api.analytics(days, vid || undefined).then(setData).catch((e) => setError(e.message))
  }, [days, vid])

  return <>
    <div className="row an-filters">
      <div className="period" role="radiogroup" aria-label={tr('Период')}>
        {PERIODS.map((p) => <button key={p.d} role="radio" aria-checked={days === p.d} className={days === p.d ? 'on' : ''} onClick={() => setDays(p.d)}>{p.l}</button>)}
      </div>
      <select aria-label={tr('Вакансия')} value={vid} onChange={(e) => setVid(e.target.value)}>
        <option value="">{tr('Все вакансии')}</option>
        {vacancies.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
      </select>
    </div>
    {error && <p className="error-box" role="alert">{error}</p>}
    {!data ? <div className="empty">{tr('Загрузка…')}</div> : data.funnel.uploaded === 0 ? (
      <p className="muted">{tr('За этот период резюме не загружали.')}</p>
    ) : <>
      <div className="stats">
        <div><div className="score">{data.funnel.uploaded}</div><div className="muted small">{plural(data.funnel.uploaded, 'резюме загружено', 'резюме загружено', 'резюме загружено')}</div></div>
        <div><div className="score">{pct(data.agreement.rate)}</div><div className="muted small">{tr`решений совпало с рекомендацией ИИ (из ${data.agreement.decided})`}</div></div>
        <div><div className="score">{hours(data.median_hours_to_decision)}</div><div className="muted small">{tr('от загрузки до решения')}<Info about={tr('Время до решения')} text={HELP.median} /></div></div>
        {data.spend && <div><div className="score">{rub(data.spend.total)}</div><div className="muted small">{tr`на ИИ за период${data.spend.per_candidate !== null ? tr`, ${rub(data.spend.per_candidate)} на кандидата` : ''}`}</div></div>}
      </div>

      <section className="stack-s">
        <h2>{tr('Воронка')}</h2>
        <FunnelChart f={data.funnel} />
      </section>

      <section className="stack-s">
        <h2>{tr('Рекомендация ИИ и решение рекрутера')}<Info about={tr('Рекомендация ИИ и решение рекрутера')} text={HELP.agreement} /></h2>
        <AgreementMatrix m={data.agreement.matrix} />
      </section>

      {Object.keys(data.reject_reasons).length > 0 && <section className="stack-s">
        <h2>{tr('Причины отказов')}</h2>
        <Bars rows={Object.entries(data.reject_reasons).toSorted((a, b) => b[1] - a[1])
          .map(([k, v]) => ({ label: k === 'none' ? tr('без причины') : REASON_LABEL[k] ?? k, value: v, text: String(v) }))} />
      </section>}

      {data.spend && <section className="stack-s">
        <h2>{tr('Расход на ИИ по месяцам')}</h2>
        <MonthChart rows={data.spend.by_month} />
        {data.spend.by_model.length > 0 && <table className="users ai-usage">
          <TableHead><th>{tr('Модель за период')}</th><th className="num">{tr('Вызовов')}</th><th className="num">{tr('Токенов')}</th><th className="num">{tr('Стоимость')}</th></TableHead>
          <tbody>{data.spend.by_model.map((m) => <tr key={m.model}><td>{m.model}</td><td className="num">{m.calls}</td>
            <td className="num">{m.tokens.toLocaleString(LOCALE)}</td><td className="num">{rub(m.cost)}</td></tr>)}</tbody>
        </table>}
      </section>}

      {data.recruiters.length > 0 && <section className="stack-s">
        <h2>{admin ? tr('Рекрутеры') : tr('Ваши решения')}</h2>
        <table className="users ai-usage">
          <TableHead><th>{tr('Рекрутер')}</th><th className="num">{tr('Решений')}</th><th className="num">{tr('Совпало с ИИ')}</th><th className="num">{tr('До решения')}</th></TableHead>
          <tbody>{data.recruiters.map((r) => <tr key={r.name}><td>{r.name}</td><td className="num">{r.decided}</td>
            <td className="num">{pct(r.agreement_rate)}</td><td className="num">{hours(r.median_hours)}</td></tr>)}</tbody>
        </table>
      </section>}

      {data.vacancies.length > 1 && <section className="stack-s">
        <h2>{tr('По вакансиям')}</h2>
        <table className="users">
          <TableHead><th>{tr('Вакансия')}</th><th className="num">{tr('Загружено')}</th><th className="num">{tr('Решений')}</th><th className="num">{tr('Интервью')}</th>
            <th className="num">{tr('Совпало с ИИ')}</th><th className="num">{tr('До решения')}</th></TableHead>
          <tbody>{data.vacancies.map((v) => <tr key={v.id}><td>{v.title}</td><td className="num">{v.uploaded}</td><td className="num">{v.decided}</td>
            <td className="num">{v.invited}</td><td className="num">{pct(v.agreement_rate)}</td><td className="num">{hours(v.median_hours)}</td></tr>)}</tbody>
        </table>
      </section>}
    </>}
  </>
}

// Воронка: четыре упорядоченных этапа одного ряда, длина полосы — доля от загруженных.
function FunnelChart({ f }: { f: Analytics['funnel'] }) {
  const base = f.uploaded || 1
  return <Bars max={base} rows={[
    { label: tr('Загружено'), value: f.uploaded, text: String(f.uploaded) },
    { label: tr('Проанализировано'), value: f.analyzed, text: `${f.analyzed} · ${pct(f.analyzed / base)}` },
    { label: tr('Принято решение'), value: f.decided, text: `${f.decided} · ${pct(f.decided / base)}` },
    { label: tr('Приглашено на интервью'), value: f.invited, text: `${f.invited} · ${pct(f.invited / base)}` },
  ]} />
}

// Горизонтальные полосы одного ряда: подпись слева, значение справа, подсказка при наведении.
function Bars({ rows, max }: { rows: { label: string; value: number; text: string }[]; max?: number }) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value))
  return (
    <div className="hbars" role="table">
      {rows.map((r) => (
        <div className="hbar" role="row" key={r.label} title={`${r.label}: ${r.text}`}>
          <span className="hbar-l" role="rowheader">{r.label}</span>
          <span className="hbar-t" role="cell" aria-label={r.text}><span className="hbar-f" style={{ width: `${Math.max(r.value ? 1.5 : 0, (100 * r.value) / top)}%` }} /></span>
          <span className="hbar-v" role="cell">{r.text}</span>
        </div>
      ))}
    </div>
  )
}

// Таблица 3×3 с заливкой одного оттенка по числу случаев; совпадения обведены.
function AgreementMatrix({ m }: { m: Analytics['agreement']['matrix'] }) {
  const max = Math.max(1, ...RECS.flatMap((r) => DECS.map((d) => m[r.id][d.id])))
  return (
    <table className="agree">
      <TableHead><th />{DECS.map((d) => <th key={d.id}>{d.label}</th>)}</TableHead>
      <tbody>{RECS.map((r) => (
        <tr key={r.id}><th scope="row">{r.label}</th>
          {DECS.map((d) => {
            const count = m[r.id][d.id]
            return <td key={d.id} className={AGREE[r.id] === d.id ? 'on' : ''} title={tr`${r.label}, решение «${d.label}»: ${count}`}
              style={{ background: count ? `rgba(51, 140, 237, ${0.12 + 0.6 * (count / max)})` : undefined }}>{count}</td>
          })}
        </tr>
      ))}</tbody>
    </table>
  )
}

// Расход по месяцам: вертикальные столбцы одного ряда, значение подписано у последнего и максимального.
function MonthChart({ rows }: { rows: { month: string; cost: number }[] }) {
  const max = Math.max(...rows.map((r) => r.cost))
  if (!max) return <p className="muted small">{tr('Расхода в рублях пока нет: цены моделей задаются в «Настройках ИИ».')}</p>
  const peak = rows.findIndex((r) => r.cost === max)
  return (
    <div className="vbars" role="table" aria-label={tr('Расход по месяцам')}>
      {rows.map((r, i) => (
        <div className="vbar" role="row" key={r.month} title={`${monthLabel(r.month)}: ${rub(r.cost)}`}>
          <span className="vbar-v" role="cell">{i === peak || i === rows.length - 1 ? rub(r.cost) : ''}</span>
          <span className="vbar-t"><span className="vbar-f" style={{ height: `${Math.max(r.cost ? 2 : 0, (100 * r.cost) / max)}%` }} /></span>
          <span className="vbar-l" role="rowheader">{monthLabel(r.month)}</span>
        </div>
      ))}
    </div>
  )
}

function AuditTable({ audit, local }: { audit: AuditEvent[]; local: boolean }) {
  return (
    <table className="users">
      <TableHead><th>{tr('Когда')}</th>{!local && <th>{tr('Кто')}</th>}<th>{tr('Действие')}</th></TableHead>
      <tbody>{audit.map((a) => (
        <tr key={a.id}>
          <td className="small">{new Date(a.created_at).toLocaleString(LOCALE)}</td>
          {!local && <td className="small">{a.user_email}</td>}
          <td className="small">{ACTIONS[a.action] ?? a.action}{typeof a.details.reason === 'string' ? ` (${REASON_LABEL[a.details.reason] ?? a.details.reason}${typeof a.details.comment === 'string' ? `: ${a.details.comment}` : ''})` : ''}</td>
        </tr>
      ))}</tbody>
    </table>
  )
}

export function OrgView() {
  const [retention, setRetention] = useState<number | ''>('')
  const [due, setDue] = useState<number | null>(null)
  const [stored, setStored] = useState<number | ''>('')
  const [audit, setAudit] = useState<AuditEvent[]>([])
  const later = useLater()
  // На этом компьютере работает один человек: столбец «Кто» показывал бы служебный адрес owner@local.
  const local = useLocal()
  const [error, setError] = useState('')
  const [from, setFrom] = useState(() => new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10))
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10))
  const badRange = Boolean(from) && Boolean(to) && from > to
  const load = () => {
    const fail = (e: Error) => setError(e.message)
    api.organization().then((o) => { setRetention(o.retention_days); setStored(o.retention_days) }).catch(fail)
    api.analytics(0).then((a) => setDue(a.retention?.due_7d ?? null)).catch(fail)
    api.audit().then(setAudit).catch(fail)
  }
  useEffect(load, [])

  const saveAll = useUnsaved(retention !== stored, async () => {
    if (retention === '') throw new Error(tr('Укажите срок хранения в днях; 0 — не удалять.'))
    await api.updateOrganization({ retention_days: retention })
    setStored(retention)
    api.analytics(0).then((a) => setDue(a.retention?.due_7d ?? null)).catch(noop)
  }, () => setRetention(stored))

  return <>
    <section data-set="retention" className="stack-s">
      <h2>{tr('Срок хранения резюме')}<Info about={tr('Срок хранения резюме')} text={HELP.retention} /></h2>
      <p className="muted small">{tr('Потом резюме и данные кандидата удалятся сами. 0 — не удалять.')}</p>
      <div className="row">
        <input type="number" min={0} max={3650} aria-label={tr('Срок хранения, дней')} value={retention}
          onChange={(e) => { setRetention(e.target.value === '' ? '' : Number(e.target.value)) }} onKeyDown={(e) => { if (e.key === 'Enter') inBackground(saveAll()) }} style={{ width: 120 }} />
        <span>{tr('дней')}</span>
      </div>
      {due !== null && due > 0 && <div className="notice n-warn">{tr`В ближайшие 7 дней будут удалены ${due} ${plural(due, 'кандидат', 'кандидата', 'кандидатов')}. Выгрузите нужные данные заранее.`}</div>}
    </section>

    <section data-set="audit" className="stack-s">
      <h2>{tr('Журнал действий')}<Info about={tr('Журнал действий')} text={HELP.audit} /></h2>
      <div className="row">
        <label className="row small" style={{ gap: 6 }}>{tr('с')}<input type="date" aria-label={tr('Начало периода')} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row small" style={{ gap: 6 }}>{tr('по')}<input type="date" aria-label={tr('Конец периода')} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
        {badRange
          ? <span className="small tag-bad-fg">{tr('Начало позже конца')}</span>
          : <a className="btn" href={api.auditExportUrl(from, to)} download onClick={() => later(() => { api.audit().then(setAudit).catch(noop) }, 1500)}><Icon name="download" />{tr('Скачать CSV')}</a>}
      </div>
      <div className="audit">
        <AuditTable audit={audit} local={local} />
      </div>
    </section>
    {error && <p className="error-box" role="alert">{error}</p>}
  </>
}

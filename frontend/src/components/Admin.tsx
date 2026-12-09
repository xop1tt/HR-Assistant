import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Analytics, AuditEvent, Decision, Recommendation, User } from '../types'
import { plural } from '../ui'
import { rub } from './AISettings'
import { REJECT_REASONS } from './RejectDialog'

const REASON_LABEL: Record<string, string> = Object.fromEntries(REJECT_REASONS.map((r) => [r.id, r.label.toLowerCase()]))

const ACTIONS: Record<string, string> = {
  'auth.login': 'Вход', 'auth.password_change': 'Смена пароля', 'organization.create': 'Создана организация',
  'organization.update': 'Изменены настройки', 'user.create': 'Добавлен пользователь', 'user.update': 'Изменён пользователь',
  'vacancy.create': 'Создана вакансия', 'vacancy.update': 'Изменена вакансия', 'vacancy.delete': 'Удалена вакансия',
  'vacancy.reanalyze': 'Повторный анализ', 'vacancy.export': 'Экспорт матрицы', 'candidate.upload': 'Загружены резюме',
  'candidate.download': 'Скачан файл резюме', 'candidate.decision': 'Решение по кандидату', 'candidate.consent': 'Согласие кандидата',
  'candidate.export': 'Выгрузка данных кандидата', 'candidate.delete': 'Удалён кандидат', 'candidate.reanalyze': 'Повторный анализ',
  'ai.settings': 'Изменены настройки ИИ', 'ai.provider_add': 'Добавлен провайдер ИИ', 'ai.provider_update': 'Изменён провайдер ИИ',
  'ai.provider_delete': 'Удалён провайдер ИИ',
}

const PERIODS = [{ d: 7, l: '7 дней' }, { d: 30, l: '30 дней' }, { d: 90, l: '90 дней' }, { d: 365, l: 'Год' }, { d: 0, l: 'Всё время' }]
const RECS: { id: Recommendation; label: string }[] = [
  { id: 'good', label: 'ИИ: рекомендован' }, { id: 'mid', label: 'ИИ: под вопросом' }, { id: 'bad', label: 'ИИ: не рекомендован' },
]
const DECS: { id: Decision; label: string }[] = [{ id: 'invite', label: 'Интервью' }, { id: 'reserve', label: 'Резерв' }, { id: 'reject', label: 'Отказ' }]
const AGREE: Record<Recommendation, Decision> = { good: 'invite', mid: 'reserve', bad: 'reject' }

const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`)
const hours = (h: number | null) => h === null ? '—' : h < 48 ? `${h.toLocaleString('ru-RU')} ч` : `${Math.round(h / 24)} дн.`
const monthLabel = (m: string) => new Date(m + '-01').toLocaleString('ru-RU', { month: 'short' }).replace('.', '')

export function Reports({ me, vacancies, onClose }: { me: User; vacancies: { id: string; title: string }[]; onClose: () => void }) {
  const admin = me.role === 'admin'
  const [tab, setTab] = useState<'analytics' | 'org'>('analytics')
  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="rep-title">
      <div className="wizard-card wide">
        <header className="wizard-head">
          <h1 id="rep-title">Отчёты</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        {admin && <div className="tabs" role="tablist" style={{ padding: '0 24px' }}>
          <button role="tab" aria-selected={tab === 'analytics'} className={tab === 'analytics' ? 'tab on' : 'tab'} onClick={() => setTab('analytics')}>Аналитика</button>
          <button role="tab" aria-selected={tab === 'org'} className={tab === 'org' ? 'tab on' : 'tab'} onClick={() => setTab('org')}>Хранение и журнал</button>
        </div>}
        <div className="wizard-body stack">
          {tab === 'analytics' ? <AnalyticsView admin={admin} vacancies={vacancies} /> : <OrgView />}
        </div>
      </div>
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
      <div className="period" role="radiogroup" aria-label="Период">
        {PERIODS.map((p) => <button key={p.d} role="radio" aria-checked={days === p.d} className={days === p.d ? 'on' : ''} onClick={() => setDays(p.d)}>{p.l}</button>)}
      </div>
      <select aria-label="Вакансия" value={vid} onChange={(e) => setVid(e.target.value)}>
        <option value="">Все вакансии</option>
        {vacancies.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
      </select>
    </div>
    {error && <p className="error-box" role="alert">{error}</p>}
    {!data ? <div className="empty">Загрузка…</div> : data.funnel.uploaded === 0 ? (
      <p className="muted">За этот период резюме не загружали.</p>
    ) : <>
      <div className="stats">
        <div><div className="score">{data.funnel.uploaded}</div><div className="muted small">{plural(data.funnel.uploaded, 'резюме загружено', 'резюме загружено', 'резюме загружено')}</div></div>
        <div><div className="score">{pct(data.agreement.rate)}</div><div className="muted small">решений совпало с рекомендацией ИИ (из {data.agreement.decided})</div></div>
        <div><div className="score">{hours(data.median_hours_to_decision)}</div><div className="muted small">от загрузки до решения, медиана</div></div>
        {data.spend && <div><div className="score">{rub(data.spend.total)}</div><div className="muted small">на ИИ за период{data.spend.per_candidate !== null ? `, ${rub(data.spend.per_candidate)} на кандидата` : ''}</div></div>}
      </div>

      <section className="stack-s">
        <h2>Воронка</h2>
        <FunnelChart f={data.funnel} />
      </section>

      <section className="stack-s">
        <h2>Рекомендация ИИ и решение рекрутера</h2>
        <p className="muted small">Сколько раз рекрутер принял каждое решение при каждой рекомендации. Совпадения — по диагонали: решение принимает человек, расхождения нормальны и помогают увидеть, где модель ошибается.</p>
        <AgreementMatrix m={data.agreement.matrix} />
      </section>

      {Object.keys(data.reject_reasons).length > 0 && <section className="stack-s">
        <h2>Причины отказов</h2>
        <Bars rows={Object.entries(data.reject_reasons).sort((a, b) => b[1] - a[1])
          .map(([k, v]) => ({ label: k === 'none' ? 'без причины' : REASON_LABEL[k] ?? k, value: v, text: String(v) }))} />
      </section>}

      {data.spend && <section className="stack-s">
        <h2>Расход на ИИ по месяцам</h2>
        <MonthChart rows={data.spend.by_month} />
        {data.spend.by_model.length > 0 && <table className="users ai-usage">
          <thead><tr><th>Модель за период</th><th className="num">Вызовов</th><th className="num">Токенов</th><th className="num">Стоимость</th></tr></thead>
          <tbody>{data.spend.by_model.map((m) => <tr key={m.model}><td>{m.model}</td><td className="num">{m.calls}</td>
            <td className="num">{m.tokens.toLocaleString('ru-RU')}</td><td className="num">{rub(m.cost)}</td></tr>)}</tbody>
        </table>}
      </section>}

      {data.recruiters.length > 0 && <section className="stack-s">
        <h2>{admin ? 'Рекрутеры' : 'Ваши решения'}</h2>
        <table className="users ai-usage">
          <thead><tr><th>Рекрутер</th><th className="num">Решений</th><th className="num">Совпало с ИИ</th><th className="num">До решения</th></tr></thead>
          <tbody>{data.recruiters.map((r) => <tr key={r.name}><td>{r.name}</td><td className="num">{r.decided}</td>
            <td className="num">{pct(r.agreement_rate)}</td><td className="num">{hours(r.median_hours)}</td></tr>)}</tbody>
        </table>
      </section>}

      {data.vacancies.length > 1 && <section className="stack-s">
        <h2>По вакансиям</h2>
        <table className="users">
          <thead><tr><th>Вакансия</th><th className="num">Загружено</th><th className="num">Решений</th><th className="num">Интервью</th>
            <th className="num">Совпало с ИИ</th><th className="num">До решения</th></tr></thead>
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
    { label: 'Загружено', value: f.uploaded, text: String(f.uploaded) },
    { label: 'Проанализировано', value: f.analyzed, text: `${f.analyzed} · ${pct(f.analyzed / base)}` },
    { label: 'Принято решение', value: f.decided, text: `${f.decided} · ${pct(f.decided / base)}` },
    { label: 'Приглашено на интервью', value: f.invited, text: `${f.invited} · ${pct(f.invited / base)}` },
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
      <thead><tr><th />{DECS.map((d) => <th key={d.id}>{d.label}</th>)}</tr></thead>
      <tbody>{RECS.map((r) => (
        <tr key={r.id}><th scope="row">{r.label}</th>
          {DECS.map((d) => {
            const n = m[r.id][d.id]
            return <td key={d.id} className={AGREE[r.id] === d.id ? 'on' : ''} title={`${r.label}, решение «${d.label}»: ${n}`}
              style={{ background: n ? `rgba(51, 140, 237, ${0.12 + 0.6 * (n / max)})` : undefined }}>{n}</td>
          })}
        </tr>
      ))}</tbody>
    </table>
  )
}

// Расход по месяцам: вертикальные столбцы одного ряда, значение подписано у последнего и максимального.
function MonthChart({ rows }: { rows: { month: string; cost: number }[] }) {
  const max = Math.max(...rows.map((r) => r.cost))
  if (!max) return <p className="muted small">Расхода в рублях пока нет: цены моделей задаются в «Настройках ИИ».</p>
  const peak = rows.findIndex((r) => r.cost === max)
  return (
    <div className="vbars" role="table" aria-label="Расход по месяцам">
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

function OrgView() {
  const [retention, setRetention] = useState<number | ''>('')
  const [due, setDue] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [audit, setAudit] = useState<AuditEvent[]>([])
  const [error, setError] = useState('')
  const load = () => {
    const fail = (e: Error) => setError(e.message)
    api.organization().then((o) => setRetention(o.retention_days)).catch(fail)
    api.analytics(0).then((a) => setDue(a.retention?.due_7d ?? null)).catch(fail)
    api.audit().then(setAudit).catch(fail)
  }
  useEffect(load, [])

  const saveRetention = async () => {
    if (retention === '') return
    setError('')
    try { await api.updateOrganization({ retention_days: retention }); setSaved(true); api.analytics(0).then((a) => setDue(a.retention?.due_7d ?? null)) } catch (e) { setError((e as Error).message) }
  }

  return <>
    <section className="stack-s">
      <h2>Срок хранения резюме</h2>
      <p className="muted small">Резюме и все данные кандидата удаляются автоматически по истечении срока. 0 — не удалять (не рекомендуется по 152-ФЗ).</p>
      <div className="row">
        <input type="number" min={0} max={3650} aria-label="Срок хранения, дней" value={retention}
          onChange={(e) => { setRetention(e.target.value === '' ? '' : Number(e.target.value)); setSaved(false) }} style={{ width: 120 }} />
        <span>дней</span>
        <button className="btn" onClick={saveRetention}>Сохранить</button>
        {saved && <span className="tag-good-fg small">Сохранено</span>}
      </div>
      {due !== null && due > 0 && <div className="notice n-warn">В ближайшие 7 дней будут удалены {due} {plural(due, 'кандидат', 'кандидата', 'кандидатов')}. Выгрузите нужные данные заранее.</div>}
    </section>

    <section className="stack-s">
      <h2>Журнал действий</h2>
      <div className="audit">
        <table className="users">
          <thead><tr><th>Когда</th><th>Кто</th><th>Действие</th></tr></thead>
          <tbody>{audit.map((a) => (
            <tr key={a.id}>
              <td className="small">{new Date(a.created_at).toLocaleString('ru-RU')}</td>
              <td className="small">{a.user_email}</td>
              <td className="small">{ACTIONS[a.action] ?? a.action}{typeof a.details.reason === 'string' ? ` (${REASON_LABEL[a.details.reason] ?? a.details.reason}${typeof a.details.comment === 'string' ? `: ${a.details.comment}` : ''})` : ''}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
    {error && <p className="error-box" role="alert">{error}</p>}
  </>
}

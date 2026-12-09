import { useEffect, useState } from 'react'
import { api } from '../api'
import type { AuditEvent, Metrics, User } from '../types'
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

export function Reports({ me, onClose }: { me: User; onClose: () => void }) {
  const admin = me.role === 'admin'
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const [retention, setRetention] = useState<number | ''>('')
  const [saved, setSaved] = useState(false)
  const [usage, setUsage] = useState<{ month: string; provider: string; model: string; analyses: number }[]>([])
  const [audit, setAudit] = useState<AuditEvent[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    const fail = (e: Error) => setError(e.message)
    api.metrics().then(setMetrics).catch(fail)
    api.organization().then((o) => setRetention(o.retention_days)).catch(fail)
    if (admin) {
      api.aiUsage().then(setUsage).catch(fail)
      api.audit().then(setAudit).catch(fail)
    }
  }, [admin])

  const saveRetention = async () => {
    if (retention === '') return
    setError('')
    try { await api.updateOrganization({ retention_days: retention }); setSaved(true) } catch (e) { setError((e as Error).message) }
  }

  const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`)

  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="rep-title">
      <div className="wizard-card wide">
        <header className="wizard-head">
          <h1 id="rep-title">Отчёты и настройки</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        <div className="wizard-body stack">
          {metrics && (
            <section className="stack-s">
              <h2>Работа с кандидатами</h2>
              <div className="stats">
                <div><div className="score">{metrics.candidates}</div><div className="muted small">резюме загружено</div></div>
                <div><div className="score">{metrics.decided}</div><div className="muted small">решений принято</div></div>
                <div><div className="score">{pct(metrics.agreement_rate)}</div><div className="muted small">решений совпало с рекомендацией ИИ</div></div>
                <div><div className="score">{metrics.median_hours_to_decision ?? '—'}</div><div className="muted small">часов от загрузки до решения (медиана)</div></div>
              </div>
            </section>
          )}

          <section className="stack-s">
            <h2>Срок хранения резюме</h2>
            <p className="muted small">Резюме и все данные кандидата удаляются автоматически по истечении срока. 0 — не удалять (не рекомендуется по 152-ФЗ).</p>
            <div className="row">
              <input type="number" min={0} max={3650} aria-label="Срок хранения, дней" value={retention} disabled={!admin}
                onChange={(e) => { setRetention(e.target.value === '' ? '' : Number(e.target.value)); setSaved(false) }} style={{ width: 120 }} />
              <span>дней</span>
              {admin && <button className="btn" onClick={saveRetention}>Сохранить</button>}
              {saved && <span className="tag-good-fg small">Сохранено</span>}
            </div>
          </section>

          {admin && <section className="stack-s">
            <h2>Использование ИИ</h2>
            {usage.length ? (
              <table className="users">
                <thead><tr><th>Месяц</th><th>Провайдер</th><th>Модель</th><th>Анализов</th></tr></thead>
                <tbody>{usage.map((u) => <tr key={u.month + u.provider + u.model}><td>{u.month}</td><td>{u.provider}</td><td>{u.model}</td><td>{u.analyses}</td></tr>)}</tbody>
              </table>
            ) : <p className="muted">Анализов пока нет.</p>}
          </section>}

          {admin && <section className="stack-s">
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
          </section>}
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  )
}

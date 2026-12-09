import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { AIBudget, AIPolicy, AIPreset, AIPrice, AIProvider, AIProviderIn, AIRole, AIRoleSetting, AISettings as Settings, AIUsage } from '../types'
import { plural } from '../ui'

const ROLES: { id: AIRole; label: string; hint: string }[] = [
  { id: 'fast', label: 'Быстрая', hint: 'разбор текста вакансии на требования' },
  { id: 'strong', label: 'Сильная', hint: 'отчёт по кандидату' },
  { id: 'fallback', label: 'Резервная', hint: 'если основная недоступна или ответила с ошибкой' },
]
const PRESETS: { id: AIPreset; label: string; hint: string }[] = [
  { id: 'economy', label: 'Экономия', hint: 'обе задачи на быстрой модели' },
  { id: 'balanced', label: 'Баланс', hint: 'требования на быстрой, отчёт на сильной' },
  { id: 'quality', label: 'Качество', hint: 'обе задачи на сильной модели' },
  { id: 'screening', label: 'Отсев + отчёт', hint: 'быстрая оценивает всех, сильная пишет отчёт только подходящим' },
]
const TASKS: Record<string, string> = {
  analyze_candidate: 'Отчёт по кандидату', extract_requirements: 'Требования из текста', test: 'Проверка связи',
}

export const rub = (x: number) => `${x.toLocaleString('ru-RU', { maximumFractionDigits: x < 100 ? 2 : 0 })} ₽`
const tokens = (x: number) => x >= 1_000_000 ? `${(x / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн` : x >= 1000 ? `${Math.round(x / 1000)} тыс.` : String(x)

// Полоса расхода бюджета: заливка по проценту, метка порога предупреждения.
export function BudgetBar({ b }: { b: AIBudget }) {
  if (!b.budget) return null
  const pct = Math.min(100, b.percent ?? 0)
  const tone = b.exceeded ? 'bad' : b.warn ? 'warn' : 'good'
  return (
    <div className="budget" role="img" aria-label={`Потрачено ${b.percent}% месячного бюджета`}>
      <div className={`budget-fill b-${tone}`} style={{ width: `${pct}%` }} />
      <div className="budget-mark" style={{ left: `${b.warn_percent}%` }} title={`Предупреждение при ${b.warn_percent}%`} />
    </div>
  )
}

// Предупреждение о бюджете для всех пользователей: с порога и до исчерпания.
export function BudgetNotice({ admin, onOpen }: { admin: boolean; onOpen: () => void }) {
  const [b, setB] = useState<AIBudget | null>(null)
  useEffect(() => { api.aiBudget().then(setB).catch(() => setB(null)) }, [])
  if (!b) return null
  const limitHit = b.user_daily_limit > 0 && b.used_24h >= b.user_daily_limit
  if (!b.warn && !limitHit) return null
  return (
    <div className={b.exceeded || limitHit ? 'notice n-bad' : 'notice n-warn'} role="status">
      <div className="stack-s" style={{ gap: 6, flex: 1 }}>
        {b.exceeded
          ? <b>Месячный бюджет на ИИ исчерпан: новые резюме не анализируются.</b>
          : b.warn && <b>Потрачено {b.percent}% месячного бюджета на ИИ: {rub(b.spent)} из {rub(b.budget)}.</b>}
        {limitHit && <span>Ваш лимит на сутки исчерпан: {b.used_24h} из {b.user_daily_limit} анализов. Новые станут доступны в течение 24 часов.</span>}
        {b.warn && <BudgetBar b={b} />}
      </div>
      {admin && b.warn && <button className="btn" onClick={onOpen}>Настройки ИИ</button>}
    </div>
  )
}

type Draft = AIProviderIn
const EMPTY: Draft = { name: '', base_url: 'https://', api_key: '', region: '', max_concurrency: 4, json_mode: true }
const STATUS: Record<AIProvider['status'], { label: string; cls: string }> = {
  ok: { label: 'отвечает', cls: 'tag-good-fg' }, down: { label: 'недоступен', cls: 'tag-bad-fg' }, unknown: { label: 'не проверялся', cls: 'muted' },
}

export function AISettings({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<Settings | null>(null)
  const [budget, setBudget] = useState<AIBudget | null>(null)
  const [usage, setUsage] = useState<AIUsage | null>(null)
  const [roles, setRoles] = useState<Partial<Record<AIRole, AIRoleSetting>>>({})
  const [preset, setPreset] = useState<AIPreset>('balanced')
  const [prices, setPrices] = useState<Record<string, AIPrice>>({})
  const [limits, setLimits] = useState({ monthly_budget: 0, user_daily_limit: 0, warn_percent: 80 })
  const [policy, setPolicy] = useState<AIPolicy>('ru_only')
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [editing, setEditing] = useState<string | null>(null)
  const [tests, setTests] = useState<Partial<Record<AIRole, { ok: boolean; message: string } | 'run'>>>({})
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')

  const apply = (x: Settings) => {
    setS(x); setRoles(x.roles); setPreset(x.preset); setPrices(x.prices); setPolicy(x.pd_policy)
    setLimits({ monthly_budget: x.monthly_budget, user_daily_limit: x.user_daily_limit, warn_percent: x.warn_percent })
    setDirty(false)
  }
  const fail = (e: Error) => setError(e.message)
  const load = () => {
    api.aiSettings().then(apply).catch(fail)
    api.aiBudget().then(setBudget).catch(fail)
    api.aiUsageMonth().then(setUsage).catch(fail)
  }
  useEffect(load, [])

  // Цены нужны для каждой выбранной модели, даже если её ещё нет в сохранённых настройках.
  const models = useMemo(() => {
    const out = new Set<string>()
    Object.values(roles).forEach((r) => r?.model && out.add(r.model.trim()))
    usage?.by_model.forEach((m) => { const name = m.key.split(' · ').slice(1).join(' · '); if (name && prices[name]) out.add(name) })
    return [...out].filter(Boolean)
  }, [roles, usage, prices])

  if (!s) return <Shell onClose={onClose}><div className="empty">{error || 'Загрузка…'}</div></Shell>

  const touch = () => { setDirty(true); setSaved(false) }
  const setRole = (role: AIRole, patch: Partial<AIRoleSetting>) => {
    const cur = roles[role] ?? { provider_id: '', model: '' }
    const next = { ...cur, ...patch }
    setRoles({ ...roles, [role]: next.provider_id ? next : undefined })
    setTests({ ...tests, [role]: undefined })
    touch()
  }

  const save = async () => {
    setError('')
    const clean = Object.fromEntries(Object.entries(roles).filter(([, r]) => r && r.provider_id && r.model.trim()))
    const missing = ROLES.find((r) => roles[r.id]?.provider_id && !roles[r.id]?.model.trim())
    if (missing) { setError(`Укажите модель для роли «${missing.label}»`); return }
    const foreign = policy === 'ru_only' && ROLES.find((r) => roles[r.id]?.provider_id && s.providers.find((p) => p.id === roles[r.id]?.provider_id)?.region === 'foreign')
    if (foreign) { setError(`Роль «${foreign.label}» назначена зарубежному провайдеру, а резюме разрешено отправлять только в Россию. Выберите другого провайдера или смените правило.`); return }
    try {
      apply(await api.saveAiSettings({ preset, roles: clean, prices: Object.fromEntries(models.map((m) => [m, prices[m] ?? { in: 0, out: 0 }])), ...limits, pd_policy: policy }))
      setSaved(true)
      api.aiBudget().then(setBudget).catch(() => {})
    } catch (e) { fail(e as Error) }
  }

  const submitProvider = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      if (editing) await api.updateAiProvider(editing, draft)
      else await api.addAiProvider(draft)
      setDraft(EMPTY); setEditing(null)
      const x = await api.aiSettings()
      setS({ ...x }) // роли и лимиты в черновике не трогаем
    } catch (err) { fail(err as Error) }
  }
  const removeProvider = async (p: AIProvider) => {
    if (!confirm(`Удалить провайдера «${p.name}» вместе с ключом?`)) return
    setError('')
    try { await api.deleteAiProvider(p.id); setS({ ...s, providers: s.providers.filter((x) => x.id !== p.id) }) } catch (e) { fail(e as Error) }
  }
  const test = async (role: AIRole) => {
    const r = roles[role]
    if (!r?.provider_id || !r.model.trim()) return
    setTests({ ...tests, [role]: 'run' })
    try {
      const res = await api.testAiProvider(r.provider_id, r.model.trim())
      setTests((t) => ({ ...t, [role]: res }))
    } catch (e) { setTests((t) => ({ ...t, [role]: { ok: false, message: (e as Error).message } })) }
  }

  const own = s.source === 'organization'
  const providerName = (id: string) => s.providers.find((p) => p.id === id)?.name ?? '—'

  return (
    <Shell onClose={onClose}>
      <section className="stack-s">
        <div className={own ? 'ok-box' : 'notice n-info'}>
          {own
            ? <>Анализы идут через ваших провайдеров: {ROLES.filter((r) => s.roles[r.id]).map((r) => `${r.label.toLowerCase()} — ${providerName(s.roles[r.id]!.provider_id)} · ${s.roles[r.id]!.model}`).join('; ')}.</>
            : <>Сейчас работают модели сервера: {Object.entries(s.server_roles).map(([k, v]) => `${ROLES.find((r) => r.id === k)?.label.toLowerCase() ?? k} — ${v.provider} · ${v.model}`).join('; ')}. Чтобы платить своему провайдеру и видеть расход в рублях, добавьте его ниже и назначьте модели.</>}
        </div>
        {budget && <div className="stats">
          <div><div className="score">{rub(budget.spent)}</div><div className="muted small">потрачено в этом месяце{budget.budget ? ` из ${rub(budget.budget)}` : ''}</div>
            {budget.budget > 0 && <div style={{ marginTop: 10 }}><BudgetBar b={budget} /></div>}</div>
          <div><div className="score">{usage ? usage.total.calls : '—'}</div><div className="muted small">{usage ? plural(usage.total.calls, 'вызов', 'вызова', 'вызовов') : 'вызовов'} модели</div></div>
          <div><div className="score">{usage ? tokens(usage.total.tokens_in + usage.total.tokens_out) : '—'}</div><div className="muted small">токенов: вход и выход</div></div>
        </div>}
      </section>

      <section className="stack-s">
        <h2>Провайдеры</h2>
        <p className="muted small">Любой OpenAI-совместимый API: Cloud.ru Foundation Models, Yandex AI Studio, свой vLLM. Ключ хранится зашифрованным и после сохранения не показывается. Доступность провайдеров проверяется каждые 5 минут; если основной недоступен, анализы сразу идут на резервную модель. Запросам к Yandex AI Studio выставляется запрет на логирование данных.</p>
        {!s.secret_ready && <div className="notice n-warn">На сервере не задан HRA_SECRET_KEY, поэтому ключи сохранить нельзя. Его задаёт тот, кто разворачивал сервер (см. docs/DEPLOY.md).</div>}
        {s.providers.length > 0 && <table className="users">
          <thead><tr><th>Название</th><th>Адрес API</th><th>Ключ</th><th>Где</th><th>Состояние</th><th /></tr></thead>
          <tbody>{s.providers.map((p) => (
            <tr key={p.id}>
              <td className="b">{p.name}</td>
              <td className="small mono">{p.base_url}</td>
              <td className="small">{p.has_key ? `••••${p.key_hint}` : <span className="muted">без ключа</span>}</td>
              <td className="small">{p.region === 'ru' ? 'Россия' : 'за рубежом'}</td>
              <td className="small">
                <span className={STATUS[p.status].cls} title={p.status_error || undefined}>{STATUS[p.status].label}</span>
                {p.checked_at && <div className="muted small">{new Date(p.checked_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</div>}
                {p.status === 'down' && p.status_error && <div className="muted small">{p.status_error}</div>}
              </td>
              <td className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn-link" onClick={() => { setEditing(p.id); setDraft({ name: p.name, base_url: p.base_url, api_key: '', region: p.region, max_concurrency: p.max_concurrency, json_mode: p.json_mode }) }}>Изменить</button>
                <button className="btn-link tag-bad-fg" onClick={() => removeProvider(p)}>Удалить</button>
              </td>
            </tr>
          ))}</tbody>
        </table>}
        <form className="ai-prov" onSubmit={submitProvider}>
          <input required aria-label="Название" placeholder="Название, например Cloud.ru" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input required aria-label="Адрес API" placeholder="https://…/v1" value={draft.base_url} onChange={(e) => setDraft({ ...draft, base_url: e.target.value })} />
          <input type="password" autoComplete="off" aria-label="Ключ API" placeholder={editing ? 'Новый ключ (пусто — оставить)' : 'Ключ API'}
            value={draft.api_key} onChange={(e) => setDraft({ ...draft, api_key: e.target.value })} />
          <button className="btn primary">{editing ? 'Сохранить' : 'Добавить'}</button>
          {editing && <button type="button" className="btn-link" onClick={() => { setEditing(null); setDraft(EMPTY) }}>Отмена</button>}
          <div className="ai-prov-more">
            <label className="small">Где обрабатываются данные
              <select value={draft.region} onChange={(e) => setDraft({ ...draft, region: e.target.value as Draft['region'] })}>
                <option value="">определить по адресу</option>
                <option value="ru">в России</option>
                <option value="foreign">за рубежом</option>
              </select>
            </label>
            <label className="small">Запросов одновременно
              <input type="number" min={1} max={64} value={draft.max_concurrency} style={{ width: 80 }}
                onChange={(e) => setDraft({ ...draft, max_concurrency: Math.min(64, Math.max(1, Number(e.target.value) || 1)) })} />
            </label>
            <label className="small check">
              <input type="checkbox" checked={draft.json_mode} onChange={(e) => setDraft({ ...draft, json_mode: e.target.checked })} />
              Режим JSON (выключите, если провайдер его не поддерживает)
            </label>
          </div>
        </form>
        <div className="stack-s">
          <div className="b">Куда можно отправлять резюме</div>
          <div className="seg-pick" role="radiogroup" aria-label="Куда можно отправлять резюме">
            {([['ru_only', 'Только в Россию', 'зарубежные провайдеры не получают резюме даже обезличенными (152-ФЗ)'],
               ['any', 'Любые провайдеры', 'включайте, если трансграничная передача у вас оформлена']] as const).map(([id, label, hint]) => (
              <button key={id} role="radio" aria-checked={policy === id} className={policy === id ? 'on' : ''}
                onClick={() => { setPolicy(id); touch() }}>
                <span className="b">{label}</span><span className="small muted">{hint}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="stack-s">
        <h2>Модели по ролям</h2>
        <div className="seg-pick" role="radiogroup" aria-label="Пресет">
          {PRESETS.map((p) => (
            <button key={p.id} role="radio" aria-checked={preset === p.id} className={preset === p.id ? 'on' : ''}
              onClick={() => { setPreset(p.id); touch() }}>
              <span className="b">{p.label}</span><span className="small muted">{p.hint}</span>
            </button>
          ))}
        </div>
        <table className="users ai-roles">
          <thead><tr><th>Роль</th><th>Провайдер</th><th>Модель</th><th /></tr></thead>
          <tbody>{ROLES.map((r) => {
            const cur = roles[r.id]
            const t = tests[r.id]
            return (
              <tr key={r.id}>
                <td><div className="b">{r.label}</div><div className="muted small">{r.hint}</div></td>
                <td>
                  <select aria-label={`Провайдер: ${r.label}`} value={cur?.provider_id ?? ''} onChange={(e) => setRole(r.id, { provider_id: e.target.value })}>
                    <option value="">{r.id === 'fallback' ? 'без резерва' : 'модель сервера'}</option>
                    {s.providers.map((p) => {
                      const blocked = policy === 'ru_only' && p.region === 'foreign'
                      return <option key={p.id} value={p.id} disabled={blocked}>{p.name}{blocked ? ' (за рубежом)' : p.status === 'down' ? ' (недоступен)' : ''}</option>
                    })}
                  </select>
                </td>
                <td><input aria-label={`Модель: ${r.label}`} placeholder="название модели" disabled={!cur?.provider_id} value={cur?.model ?? ''}
                  onChange={(e) => setRole(r.id, { model: e.target.value })} /></td>
                <td>
                  <button className="btn" disabled={!cur?.provider_id || !cur.model.trim() || t === 'run'} onClick={() => test(r.id)}>
                    {t === 'run' ? 'Проверяю…' : 'Проверить'}</button>
                  {t && t !== 'run' && <div className={`small ${t.ok ? 'tag-good-fg' : 'tag-bad-fg'}`}>{t.message}</div>}
                </td>
              </tr>
            )
          })}</tbody>
        </table>
      </section>

      {models.length > 0 && <section className="stack-s">
        <h2>Цены моделей</h2>
        <p className="muted small">Рубли за 1 млн токенов, как в тарифе провайдера. По ним считается расход и бюджет; без цены вызовы учитываются только в токенах.</p>
        <table className="users ai-prices">
          <thead><tr><th>Модель</th><th>Входные токены, ₽</th><th>Выходные токены, ₽</th></tr></thead>
          <tbody>{models.map((m) => {
            const p = prices[m] ?? { in: 0, out: 0 }
            const set = (k: keyof AIPrice, v: string) => { setPrices({ ...prices, [m]: { ...p, [k]: Math.max(0, Number(v) || 0) } }); touch() }
            return (
              <tr key={m}>
                <td className="mono small">{m}</td>
                <td><input type="number" min={0} step="any" aria-label={`Цена входа ${m}`} value={p.in} onChange={(e) => set('in', e.target.value)} style={{ width: 120 }} /></td>
                <td><input type="number" min={0} step="any" aria-label={`Цена выхода ${m}`} value={p.out} onChange={(e) => set('out', e.target.value)} style={{ width: 120 }} /></td>
              </tr>
            )
          })}</tbody>
        </table>
      </section>}

      <section className="stack-s">
        <h2>Бюджет и лимиты</h2>
        <div className="ai-limits">
          <label className="field">Бюджет в месяц, ₽
            <input type="number" min={0} value={limits.monthly_budget} onChange={(e) => { setLimits({ ...limits, monthly_budget: Math.max(0, Number(e.target.value) || 0) }); touch() }} />
            <span className="muted small">0 — без ограничения. Когда бюджет исчерпан, новые резюме не анализируются до следующего месяца.</span>
          </label>
          <label className="field">Предупреждать при, %
            <input type="number" min={1} max={100} value={limits.warn_percent} onChange={(e) => { setLimits({ ...limits, warn_percent: Math.min(100, Math.max(1, Number(e.target.value) || 80)) }); touch() }} />
            <span className="muted small">Все пользователи увидят предупреждение на главной.</span>
          </label>
          <label className="field">Анализов на пользователя за 24 часа
            <input type="number" min={0} value={limits.user_daily_limit} onChange={(e) => { setLimits({ ...limits, user_daily_limit: Math.max(0, Number(e.target.value) || 0) }); touch() }} />
            <span className="muted small">0 — без ограничения. Считаются загрузки и повторные анализы.</span>
          </label>
        </div>
      </section>

      <div className="row ai-save">
        <button className="btn primary" disabled={!dirty} onClick={save}>Сохранить настройки</button>
        {saved && !dirty && <span className="tag-good-fg small">Сохранено</span>}
        {dirty && <span className="muted small">Есть несохранённые изменения</span>}
      </div>

      {usage && usage.total.calls > 0 && <section className="stack-s">
        <h2>Расход за {new Date(usage.month + '-01').toLocaleString('ru-RU', { month: 'long', year: 'numeric' })}</h2>
        <UsageTable title="Модель" rows={usage.by_model} />
        <UsageTable title="Задача" rows={usage.by_task.map((r) => ({ ...r, key: TASKS[r.key] ?? r.key }))} />
        <UsageTable title="Пользователь" rows={usage.by_user} />
      </section>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </Shell>
  )
}

function UsageTable({ title, rows }: { title: string; rows: AIUsage['by_model'] }) {
  return (
    <table className="users ai-usage">
      <thead><tr><th>{title}</th><th className="num">Вызовов</th><th className="num">Токенов</th><th className="num">Стоимость</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.key}><td>{r.key}</td><td className="num">{r.calls}</td><td className="num">{tokens(r.tokens_in + r.tokens_out)}</td><td className="num">{rub(r.cost)}</td></tr>
      ))}</tbody>
    </table>
  )
}

function Shell({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="ai-title">
      <div className="wizard-card wide">
        <header className="wizard-head">
          <h1 id="ai-title">Настройки ИИ</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        <div className="wizard-body stack">{children}</div>
      </div>
    </div>
  )
}

import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { TableHead } from './TableHead'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from '../api'
import type { AIBudget, AICatalog, AIModels, AIPolicy, AIPreset, AIPrice, AIRole, AIRoleSetting, AISettings as Settings, AIUsage, AIPricing } from '../types'
import { plural, useLocal } from '../ui'
import { AccountsSection, templateOf } from './AIAccounts'
import { ModelSelect } from './AIConnect'
import { Sheet } from './Overlay'
import { useUnsaved } from './Unsaved'
import type { Route } from '../router'
import { noop } from '../noop'

const ROLES: { id: AIRole; label: string; hint: string }[] = [
  { id: 'fast', label: tr('Быстрая'), hint: tr('выделяет требования из текста вакансии') },
  { id: 'strong', label: tr('Умная'), hint: tr('пишет отчёт по кандидату') },
  { id: 'fallback', label: tr('Запасная'), hint: tr('включается, если основная не ответила') },
]
const PRESETS: { id: AIPreset; label: string; hint: string }[] = [
  { id: 'economy', label: tr('Дешевле'), hint: tr('всё делает быстрая модель') },
  { id: 'balanced', label: tr('Сбалансированно'), hint: tr('требования — быстрая, отчёты — умная') },
  { id: 'quality', label: tr('Точнее'), hint: tr('всё делает умная модель') },
  { id: 'screening', label: tr('Сначала отсев'), hint: tr('быстрая проверяет всех, умная пишет отчёт только подходящим') },
]
const TASKS: Record<string, string> = {
  analyze_candidate: tr('Отчёт по кандидату'), extract_requirements: tr('Требования из текста'), test: tr('Проверка связи'),
}
// Подписи типов запросов для прикидки стоимости (ключ — id из /api/ai/pricing).
const REQ_LABEL: Record<string, string> = {
  analyze: tr('Анализ резюме'), summary: tr('Сводка'), chat: tr('Вопрос'),
}

export const rub = (x: number) => `${x.toLocaleString(LOCALE, { maximumFractionDigits: x < 100 ? 2 : 0 })} ₽`
const tokens = (x: number) => x >= 1_000_000 ? tr`${(x / 1_000_000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} млн` : x >= 1000 ? tr`${Math.round(x / 1000)} тыс.` : String(x)

// Полоса расхода бюджета: заливка по проценту, метка порога предупреждения.
export function BudgetBar({ b }: { b: AIBudget }) {
  if (!b.budget) return null
  const pct = Math.min(100, b.percent ?? 0)
  const tone = b.exceeded ? 'bad' : b.warn ? 'warn' : 'good'
  return (
    <div className="budget" role="img" aria-label={tr`Потрачено ${b.percent}% месячного бюджета`}>
      <div className={`budget-fill b-${tone}`} style={{ width: `${pct}%` }} />
      <div className="budget-mark" style={{ left: `${b.warn_percent}%` }} title={tr`Предупреждение при ${b.warn_percent}%`} />
    </div>
  )
}

// Предупреждение о бюджете для всех пользователей: с порога и до исчерпания.
// Предупреждения над рабочими экранами: модель не подключена; бюджет на ИИ или суточный лимит на исходе.
export function BudgetNotice({ admin, go }: { admin: boolean; go: (r: Route) => void }) {
  const [b, setB] = useState<AIBudget | null>(null)
  const [noModel, setNoModel] = useState(false)
  useEffect(() => {
    api.aiBudget().then(setB).catch(() => setB(null))
    api.aiStatus().then((s) => setNoModel(Object.keys(s.roles).length === 0)).catch(() => setNoModel(false))
  }, [])
  if (noModel) {
    return (
      <div className="notice n-warn" role="status">
        <span className="grow"><b>{tr('ИИ не подключён.')}</b> {tr`Резюме загружаются, но не оцениваются: баллов, выводов и вопросов к интервью не будет. ${admin ? tr('Подключите провайдера ИИ — это пара минут, и анализ можно будет повторить.') : tr('Попросите владельца подключить ИИ.')}`}</span>
        {admin && <button className="btn" onClick={() => go({ page: 'settings', section: 'ai' })}>{tr('Подключить ИИ')}</button>}
      </div>
    )
  }
  if (!b) return null
  const limitHit = b.user_daily_limit > 0 && b.used_24h >= b.user_daily_limit
  if (!b.warn && !limitHit) return null
  return (
    <div className={b.exceeded || limitHit ? 'notice n-bad' : 'notice n-warn'} role="status">
      <div className="stack-s" style={{ gap: 6, flex: 1 }}>
        {b.exceeded
          ? <b>{tr('Месячный бюджет на ИИ исчерпан: новые резюме не анализируются.')}</b>
          : b.warn && <b>{tr`Потрачено ${b.percent}% месячного бюджета на ИИ: ${rub(b.spent)} из ${rub(b.budget)}.`}</b>}
        {limitHit && <span>{tr`Ваш лимит на сутки исчерпан: ${b.used_24h} из ${b.user_daily_limit} анализов. Новые станут доступны в течение 24 часов.`}</span>}
        {b.warn && <BudgetBar b={b} />}
      </div>
      {admin && b.warn && <button className="btn" onClick={() => go({ page: 'settings', section: 'ai-limits' })}>{tr('Бюджеты и лимиты')}</button>}
    </div>
  )
}

// Раздел «ИИ» из двух подразделов: view='models' — «Провайдеры и модели», view='limits' — «Бюджеты и лимиты».
// Настройки на сервере общие, поэтому каждый подраздел сохраняет их целиком: свою часть — из черновика,
// чужую — такой, какой она загружена.
export function AISettings({ view, onClose }: { view: 'models' | 'limits'; onClose: () => void }) {
  const [s, setS] = useState<Settings | null>(null)
  const local = useLocal()
  const [budget, setBudget] = useState<AIBudget | null>(null)
  const [usage, setUsage] = useState<AIUsage | null>(null)
  const [pricing, setPricing] = useState<AIPricing | null>(null)
  const [roles, setRoles] = useState<Partial<Record<AIRole, AIRoleSetting>>>({})
  const [preset, setPreset] = useState<AIPreset>('balanced')
  const [prices, setPrices] = useState<Record<string, AIPrice>>({})
  const [limits, setLimits] = useState({ monthly_budget: 0, user_daily_limit: 0, warn_percent: 80 })
  const [policy, setPolicy] = useState<AIPolicy>('ru_only')
  const [catalog, setCatalog] = useState<AICatalog | null>(null)
  // Модели, которые отдаёт каждая учётная запись: загружаются при выборе учётной записи для роли.
  const [lists, setLists] = useState<Record<string, AIModels | 'run'>>({})
  const [tests, setTests] = useState<Partial<Record<AIRole, { ok: boolean; message: string } | 'run'>>>({})
  const [error, setError] = useState('')

  const apply = (x: Settings) => {
    setS(x); setRoles(x.roles); setPreset(x.preset); setPrices(x.prices); setPolicy(x.pd_policy)
    setLimits({ monthly_budget: x.monthly_budget, user_daily_limit: x.user_daily_limit, warn_percent: x.warn_percent })
  }
  const fail = (e: Error) => setError(e.message)
  const load = () => {
    api.aiSettings().then(apply).catch(fail)
    api.aiBudget().then(setBudget).catch(fail)
    api.aiUsageMonth().then(setUsage).catch(fail)
    api.aiPricing().then(setPricing).catch(noop)
    api.aiCatalog().then(setCatalog).catch(fail)
  }
  useEffect(load, [])
  const loadModels = (id: string, force = false) => {
    if (!id || (!force && lists[id])) return
    setLists((l) => ({ ...l, [id]: 'run' }))
    api.aiModels(id).then((m) => setLists((l) => ({ ...l, [id]: m })))
      .catch((e) => setLists((l) => ({ ...l, [id]: { ok: false, models: [], message: (e as Error).message } })))
  }
  // Списки моделей для уже назначенных ролей — сразу после загрузки настроек.
  useEffect(() => { Object.values(roles).forEach((r) => r?.provider_id && loadModels(r.provider_id)) }, [s?.providers.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Цены нужны для каждой выбранной модели, даже если её ещё нет в сохранённых настройках.
  const models = useMemo(() => {
    const out = new Set<string>()
    Object.values(roles).forEach((r) => r?.model && out.add(r.model.trim()))
    usage?.by_model.forEach((m) => { const name = m.key.split(' · ').slice(1).join(' · '); if (name && prices[name]) out.add(name) })
    return [...out].filter(Boolean)
  }, [roles, usage, prices])

  const title = <>{tr('ИИ')}<span className="settings-crumb"> / {view === 'models' ? tr('Провайдеры и модели') : tr('Бюджеты и лимиты')}</span></>
  const save = async () => {
    if (!s) return
    const clean = Object.fromEntries(Object.entries(roles).filter(([, r]) => r?.provider_id && r.model.trim()))
    const missing = ROLES.find((r) => roles[r.id]?.provider_id && !roles[r.id]?.model.trim())
    if (missing) throw new Error(tr`Впишите название модели в строке «${missing.label}»`)
    const foreign = policy === 'ru_only' && ROLES.find((r) => roles[r.id]?.provider_id && s.providers.find((p) => p.id === roles[r.id]?.provider_id)?.region === 'foreign')
    if (foreign) throw new Error(tr`«${foreign.label}» модель работает за границей, а резюме сейчас можно отправлять только в Россию. Выберите другого провайдера или измените правило «Куда можно отправлять резюме».`)
    apply(await api.saveAiSettings({ preset, roles: clean, prices: Object.fromEntries(models.map((m) => [m, prices[m] ?? { in: 0, out: 0 }])), ...limits, pd_policy: policy }))
    api.aiBudget().then(setBudget).catch(noop)
    api.aiPricing().then(setPricing).catch(noop)
  }
  // Сравниваем с сохранённым: вернули прежнее значение — плашка исчезает.
  const state = (x: Pick<Settings, 'roles' | 'preset' | 'prices' | 'pd_policy' | 'monthly_budget' | 'user_daily_limit' | 'warn_percent'>) =>
    JSON.stringify([x.roles, x.preset, x.prices, x.pd_policy, x.monthly_budget, x.user_daily_limit, x.warn_percent])
  const dirty = s !== null && state(s) !== state({ roles, preset, prices, pd_policy: policy, ...limits })
  useUnsaved(dirty, save, () => { if (s) { apply(s); setTests({}) } })

  if (!s) return <Sheet title={title} onClose={onClose} size="wide"><div className="empty">{error || tr('Загрузка…')}</div></Sheet>

  const setRole = (role: AIRole, patch: Partial<AIRoleSetting>) => {
    const cur = roles[role] ?? { provider_id: '', model: '' }
    const next = { ...cur, ...patch }
    setRoles({ ...roles, [role]: next.provider_id ? next : undefined })
    setTests({ ...tests, [role]: undefined })
    if (patch.provider_id) loadModels(patch.provider_id)
  }

  const reloadProviders = async () => {
    try { const fresh = await api.aiSettings(); setS({ ...fresh }) } catch (e) { fail(e as Error) } // роли и лимиты в черновике не трогаем
  }
  const test = async (role: AIRole) => {
    const choice = roles[role]
    if (!choice?.provider_id || !choice.model.trim()) return
    setTests({ ...tests, [role]: 'run' })
    try {
      const res = await api.testAiProvider(choice.provider_id, choice.model.trim())
      setTests((t) => ({ ...t, [role]: res }))
    } catch (e) { setTests((t) => ({ ...t, [role]: { ok: false, message: (e as Error).message } })) }
  }

  const own = s.source === 'organization'
  // Мок-модель: анализ по ключевым словам без нейросети (демо). Говорим об этом прямо.
  const demo = !own && Object.values(s.server_roles).every((v) => v.provider === 'mock')
  const builtIn = local ? tr('встроенные модели программы') : tr('модели сервера')
  const providerName = (id: string) => s.providers.find((p) => p.id === id)?.name ?? '—'

  if (view === 'limits') return (
    <Sheet title={title} onClose={onClose} size="wide">
      {budget && <div className="stats">
        <div><div className="score">{rub(budget.spent)}</div><div className="muted small">{tr`потрачено в этом месяце${budget.budget ? tr` из ${rub(budget.budget)}` : ''}`}</div>
          {budget.budget > 0 && <div style={{ marginTop: 10 }}><BudgetBar b={budget} /></div>}</div>
        <div><div className="score">{usage ? usage.total.calls : '—'}</div><div className="muted small">{tr`${usage ? plural(usage.total.calls, 'вызов', 'вызова', 'вызовов') : tr('вызовов')} модели`}</div></div>
        <div><div className="score">{usage ? tokens(usage.total.tokens_in + usage.total.tokens_out) : '—'}</div><div className="muted small">{tr('токенов: вход и выход')}<Info about={tr('Что такое токены')} text={HELP.tokens} /></div></div>
      </div>}

      <section className="stack-s">
        <h2>{tr('Ограничения')}</h2>
        <div className="ai-limits">
          <LimitField anchor="budget" id="lim-budget" label={tr('Бюджет на месяц, ₽')} about={tr('Месячный бюджет')} help={HELP.budget} hint={tr('0 — без ограничения')}>
            <input id="lim-budget" type="number" min={0} value={limits.monthly_budget} onChange={(e) => { setLimits({ ...limits, monthly_budget: Math.max(0, Number(e.target.value) || 0) }) }} />
          </LimitField>
          <LimitField anchor="budget-warn" id="lim-warn" label={tr('Предупредить при расходе, %')} about={tr('Предупреждение о расходе')} help={HELP.warnPercent}>
            <input id="lim-warn" type="number" min={1} max={100} value={limits.warn_percent} onChange={(e) => { setLimits({ ...limits, warn_percent: Math.min(100, Math.max(1, Number(e.target.value) || 80)) }) }} />
          </LimitField>
          <LimitField anchor="daily-limit" id="lim-day" label={tr('Резюме в сутки на человека')} about={tr('Лимит на человека')} help={HELP.dailyLimit} hint={tr('0 — без ограничения')}>
            <input id="lim-day" type="number" min={0} value={limits.user_daily_limit} onChange={(e) => { setLimits({ ...limits, user_daily_limit: Math.max(0, Number(e.target.value) || 0) }) }} />
          </LimitField>
        </div>
      </section>

      {models.length > 0 && <section data-set="prices" className="stack-s">
        <h2>{tr('Цены моделей')}<Info about={tr('Цены моделей')} text={HELP.prices} /></h2>
        <p className="muted small">{tr('За 1 млн токенов, из тарифов провайдера.')}</p>
        <table className="users ai-prices">
          <TableHead><th>{tr('Модель')}</th><th>{tr('Текст, который отправляем, ₽')}</th><th>{tr('Ответ модели, ₽')}</th></TableHead>
          <tbody>{models.map((m) => {
            const price = prices[m] ?? { in: 0, out: 0 }
            const set = (k: keyof AIPrice, v: string) => { setPrices({ ...prices, [m]: { ...price, [k]: Math.max(0, Number(v) || 0) } }) }
            return (
              <tr key={m}>
                <td className="mono small">{m}</td>
                <td><input type="number" min={0} step="any" aria-label={tr`Цена входа ${m}`} value={price.in} onChange={(e) => set('in', e.target.value)} style={{ width: 120 }} /></td>
                <td><input type="number" min={0} step="any" aria-label={tr`Цена выхода ${m}`} value={price.out} onChange={(e) => set('out', e.target.value)} style={{ width: 120 }} /></td>
              </tr>
            )
          })}</tbody>
        </table>
      </section>}

      {pricing && <section data-set="estimate" className="stack-s">
        <h2>{tr('Примерная стоимость запроса')}</h2>
        <p className="muted small">{tr`Приблизительно, для порядка величины. Цены сверены ${new Date(pricing.checked).toLocaleDateString(LOCALE)}.`}</p>
        {pricing.selected.length > 0 && <table className="users">
          <TableHead><th>{tr('Ваша модель')}</th>{pricing.requests.map((q) => <th key={q.id}>{REQ_LABEL[q.id] ?? q.id}</th>)}</TableHead>
          <tbody>{pricing.selected.map((m) => (
            <tr key={m.model}>
              <td className="mono small">{m.model}{m.role === pricing.analysis_role ? tr(' · анализ') : ''}{m.source === 'reference' ? tr(' · по ориентиру') : ''}</td>
              {pricing.requests.map((q) => <td key={q.id}>{m.costs ? rub(m.costs[q.id] ?? 0) : tr('укажите цену')}</td>)}
            </tr>
          ))}</tbody>
        </table>}
        <p className="muted small">{tr('Ориентир по провайдерам:')}</p>
        <table className="users">
          <TableHead><th>{tr('Провайдер')}</th><th>{tr('Модель')}</th>{pricing.requests.map((q) => <th key={q.id}>{REQ_LABEL[q.id] ?? q.id}</th>)}</TableHead>
          <tbody>{pricing.reference.map((m) => (
            <tr key={m.model}>
              <td>{m.provider}</td>
              <td className="mono small"><a href={m.url} target="_blank" rel="noreferrer">{m.model}</a></td>
              {pricing.requests.map((q) => <td key={q.id}>{m.costs ? rub(m.costs[q.id] ?? 0) : '—'}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </section>}

      {usage && usage.total.calls > 0 && <section className="stack-s">
        <h2>{tr`Расход за ${new Date(`${usage.month}-01`).toLocaleString(LOCALE, { month: 'long', year: 'numeric' })}`}</h2>
        <UsageTable title={tr('Модель')} rows={usage.by_model} />
        <UsageTable title={tr('Задача')} rows={usage.by_task.map((r) => ({ ...r, key: TASKS[r.key] ?? r.key }))} />
        <UsageTable title={tr('Пользователь')} rows={usage.by_user} />
      </section>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )

  const chosen = ROLES.flatMap((r) => {
    const role = s.roles[r.id]
    return role ? [tr`${r.label.toLowerCase()} модель — ${providerName(role.provider_id)} · ${role.model}`] : []
  })
  const rolesTable = (
    <table className="users ai-roles">
      <TableHead><th>{tr('Модель')}</th><th>{tr('Провайдер')}</th><th>{tr('Название модели')}</th><th /></TableHead>
      <tbody>{ROLES.map((r) => {
        const cur = roles[r.id]
        const probe = tests[r.id]
        return (
          <tr key={r.id}>
            <td><div className="b">{r.label}</div><div className="muted small">{r.hint}</div></td>
            <td>
              <select aria-label={tr`Провайдер: ${r.label}`} value={cur?.provider_id ?? ''} onChange={(e) => setRole(r.id, { provider_id: e.target.value })}>
                <option value="">{r.id === 'fallback' ? tr('не нужна') : local ? tr('встроенная') : tr('модель сервера')}</option>
                {s.providers.map((p) => {
                  const blocked = policy === 'ru_only' && p.region === 'foreign'
                  return <option key={p.id} value={p.id} disabled={blocked}>{p.name}{blocked ? tr(' (за рубежом)') : p.status === 'down' ? tr(' (недоступен)') : ''}</option>
                })}
              </select>
            </td>
            <td><ModelPicker role={r.label} value={cur?.model ?? ''} disabled={!cur?.provider_id}
              list={cur?.provider_id ? lists[cur.provider_id] : undefined}
              hint={cur?.provider_id ? templateOf(catalog, s.providers.find((p) => p.id === cur.provider_id) ?? { template: '', kind: 'openai_compatible' })?.model_hint : undefined}
              onReload={() => cur?.provider_id && loadModels(cur.provider_id, true)}
              onChange={(model) => setRole(r.id, { model })} /></td>
            <td>
              <button className="btn" disabled={!cur?.provider_id || !cur.model.trim() || probe === 'run'} onClick={() => test(r.id)}>
                {probe === 'run' ? tr('Проверяю…') : tr('Проверить')}</button>
              {probe && probe !== 'run' && <div className={`small ${probe.ok ? 'tag-good-fg' : 'tag-bad-fg'}`}>{probe.message}</div>}
            </td>
          </tr>
        )
      })}</tbody>
    </table>
  )
  return (
    <Sheet title={title} onClose={onClose} size="wide">
      <div className={own ? 'ok-box' : 'notice n-info'}>
        {own
          ? tr`ИИ подключён: ${chosen.join('; ')}.`
          : Object.keys(s.server_roles).length === 0
            ? <span><b>{tr('ИИ не подключён.')}</b> {tr('Резюме не оцениваются. Добавьте провайдера: это займёт пару минут.')}</span>
            : demo
            ? <span><b>{tr('Сейчас работает демонстрационный режим.')}</b> {tr('Оценки приблизительные: нейросеть не подключена.')}</span>
            : tr`Сейчас работают ${builtIn}: ${Object.entries(s.server_roles).map(([k, v]) => `${ROLES.find((r) => r.id === k)?.label.toLowerCase() ?? k} — ${v.provider} · ${v.model}`).join('; ')}.`}
      </div>

      <AccountsSection providers={s.providers} catalog={catalog} secretReady={s.secret_ready}
        onChanged={() => { setLists({}); inBackground(reloadProviders()) }}
        onConnected={() => { setLists({}); api.aiSettings().then(apply).catch(fail) }} onError={setError} />

      <section data-set="policy" className="stack-s">
          <h2>{tr('Куда можно отправлять резюме')}<Info about={tr('Куда можно отправлять резюме')} text={HELP.policy} /></h2>
          <div className="seg-pick" role="radiogroup" aria-label={tr('Куда можно отправлять резюме')}>
            {([['ru_only', tr('Только в Россию'), tr('зарубежные сервисы резюме не получат')],
               ['any', tr('В любую страну'), tr('если передача за границу оформлена по закону')]] as const).map(([id, label, hint]) => (
              <button key={id} role="radio" aria-checked={policy === id} className={policy === id ? 'on' : ''}
                onClick={() => { setPolicy(id) }}>
                <span className="b">{label}</span><span className="small muted">{hint}</span>
              </button>
            ))}
          </div>
      </section>

      <section data-set="models" className="stack-s">
        <h2>{tr('Какие модели что делают')}<Info about={tr('Какие модели что делают')} text={HELP.models} /></h2>
        <div className="seg-pick" role="radiogroup" aria-label={tr('Как распределять задачи')}>
          {PRESETS.map((p) => (
            <button key={p.id} role="radio" aria-checked={preset === p.id} className={preset === p.id ? 'on' : ''}
              onClick={() => { setPreset(p.id) }}>
              <span className="b">{p.label}</span><span className="small muted">{p.hint}</span>
            </button>
          ))}
        </div>
        {rolesTable}
      </section>
      {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )
}

// Подпись связана с полем через htmlFor: значок «i» внутри label забрал бы её себе.
function LimitField({ anchor, id, label, about, help, hint, children }: {
  anchor: string; id: string; label: string; about: string; help: string; hint?: string; children: ReactNode
}) {
  return (
    <div className="field" data-set={anchor}><span className="lim-t"><label htmlFor={id}>{label}</label><Info about={about} text={help} /></span>
      {children}
      {hint && <span className="muted small">{hint}</span>}
    </div>
  )
}

function ModelPicker({ role, value, disabled, list, hint, onChange, onReload }: {
  role: string; value: string; disabled: boolean; list?: AIModels | 'run'; hint?: string
  onChange: (v: string) => void; onReload: () => void
}) {
  const models = list && list !== 'run' ? list.models : []
  return (
    <div className="stack-s" style={{ gap: 4 }}>
      {models.length > 0
        ? <ModelSelect key={models.join('|')} label={tr`Модель: ${role}`} value={value} models={models} onChange={onChange} disabled={disabled} />
        : <input aria-label={tr`Модель: ${role}`} disabled={disabled} value={value} placeholder={hint || tr('название модели')} className="mono"
          onChange={(e) => onChange(e.target.value)} />}
      {!disabled && <span className="muted small">
        {list === 'run' ? tr('Загружаю список моделей…')
          : list && !list.ok ? <span className="tag-bad-fg">{list.message}</span>
          : list && models.length ? tr`${models.length} ${plural(models.length, 'модель', 'модели', 'моделей')} у провайдера`
          : list ? list.message : null}
        {list && list !== 'run' && <> <button type="button" className="btn-link small" onClick={onReload}>{tr('Обновить список')}</button></>}
      </span>}
    </div>
  )
}

function UsageTable({ title, rows }: { title: string; rows: AIUsage['by_model'] }) {
  return (
    <table className="users ai-usage">
      <TableHead><th>{title}</th><th className="num">{tr('Вызовов')}</th><th className="num">{tr('Токенов')}</th><th className="num">{tr('Стоимость')}</th></TableHead>
      <tbody>{rows.map((r) => (
        <tr key={r.key}><td>{r.key}</td><td className="num">{r.calls}</td><td className="num">{tokens(r.tokens_in + r.tokens_out)}</td><td className="num">{rub(r.cost)}</td></tr>
      ))}</tbody>
    </table>
  )
}

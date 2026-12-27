import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { AIBudget, AICatalog, AIModels, AIPolicy, AIPreset, AIPrice, AIRole, AIRoleSetting, AISettings as Settings, AIUsage } from '../types'
import { plural, useLocal } from '../ui'
import { AccountsSection, templateOf } from './AIAccounts'
import { ModelSelect } from './AIConnect'
import { Sheet } from './Overlay'
import { useUnsaved } from './Unsaved'
import type { Route } from '../router'

const ROLES: { id: AIRole; label: string; hint: string }[] = [
  { id: 'fast', label: 'Быстрая', hint: 'выделяет требования из текста вакансии' },
  { id: 'strong', label: 'Умная', hint: 'пишет отчёт по кандидату' },
  { id: 'fallback', label: 'Запасная', hint: 'включается, если основная не ответила' },
]
const PRESETS: { id: AIPreset; label: string; hint: string }[] = [
  { id: 'economy', label: 'Дешевле', hint: 'всё делает быстрая модель' },
  { id: 'balanced', label: 'Сбалансированно', hint: 'требования — быстрая, отчёты — умная' },
  { id: 'quality', label: 'Точнее', hint: 'всё делает умная модель' },
  { id: 'screening', label: 'Сначала отсев', hint: 'быстрая проверяет всех, умная пишет отчёт только подходящим' },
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
        <span className="grow"><b>ИИ не подключён.</b> Резюме загружаются, но не оцениваются: баллов, выводов и вопросов
          к интервью не будет. {admin ? 'Подключите провайдера ИИ — это пара минут, и анализ можно будет повторить.' : 'Попросите владельца подключить ИИ.'}</span>
        {admin && <button className="btn" onClick={() => go({ page: 'settings', section: 'ai' })}>Подключить ИИ</button>}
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
          ? <b>Месячный бюджет на ИИ исчерпан: новые резюме не анализируются.</b>
          : b.warn && <b>Потрачено {b.percent}% месячного бюджета на ИИ: {rub(b.spent)} из {rub(b.budget)}.</b>}
        {limitHit && <span>Ваш лимит на сутки исчерпан: {b.used_24h} из {b.user_daily_limit} анализов. Новые станут доступны в течение 24 часов.</span>}
        {b.warn && <BudgetBar b={b} />}
      </div>
      {admin && b.warn && <button className="btn" onClick={() => go({ page: 'settings', section: 'ai-limits' })}>Бюджеты и лимиты</button>}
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

  const title = <>ИИ<span className="settings-crumb"> / {view === 'models' ? 'Провайдеры и модели' : 'Бюджеты и лимиты'}</span></>
  const save = async () => {
    if (!s) return
    const clean = Object.fromEntries(Object.entries(roles).filter(([, r]) => r && r.provider_id && r.model.trim()))
    const missing = ROLES.find((r) => roles[r.id]?.provider_id && !roles[r.id]?.model.trim())
    if (missing) throw new Error(`Впишите название модели в строке «${missing.label}»`)
    const foreign = policy === 'ru_only' && ROLES.find((r) => roles[r.id]?.provider_id && s.providers.find((p) => p.id === roles[r.id]?.provider_id)?.region === 'foreign')
    if (foreign) throw new Error(`«${foreign.label}» модель работает за границей, а резюме сейчас можно отправлять только в Россию. Выберите другого провайдера или измените правило «Куда можно отправлять резюме».`)
    apply(await api.saveAiSettings({ preset, roles: clean, prices: Object.fromEntries(models.map((m) => [m, prices[m] ?? { in: 0, out: 0 }])), ...limits, pd_policy: policy }))
    api.aiBudget().then(setBudget).catch(() => {})
  }
  // Сравниваем с сохранённым: вернули прежнее значение — плашка исчезает.
  const state = (x: Pick<Settings, 'roles' | 'preset' | 'prices' | 'pd_policy' | 'monthly_budget' | 'user_daily_limit' | 'warn_percent'>) =>
    JSON.stringify([x.roles, x.preset, x.prices, x.pd_policy, x.monthly_budget, x.user_daily_limit, x.warn_percent])
  const dirty = !!s && state(s) !== state({ roles, preset, prices, pd_policy: policy, ...limits })
  useUnsaved(dirty, save, () => { if (s) { apply(s); setTests({}) } })

  if (!s) return <Sheet title={title} onClose={onClose} size="wide"><div className="empty">{error || 'Загрузка…'}</div></Sheet>

  const setRole = (role: AIRole, patch: Partial<AIRoleSetting>) => {
    const cur = roles[role] ?? { provider_id: '', model: '' }
    const next = { ...cur, ...patch }
    setRoles({ ...roles, [role]: next.provider_id ? next : undefined })
    setTests({ ...tests, [role]: undefined })
    if (patch.provider_id) loadModels(patch.provider_id)
  }

  const reloadProviders = async () => {
    try { const x = await api.aiSettings(); setS({ ...x }) } catch (e) { fail(e as Error) } // роли и лимиты в черновике не трогаем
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
  // Мок-модель: анализ по ключевым словам без нейросети (демо). Говорим об этом прямо.
  const demo = !own && Object.values(s.server_roles).every((v) => v.provider === 'mock')
  const builtIn = local ? 'встроенные модели программы' : 'модели сервера'
  const providerName = (id: string) => s.providers.find((p) => p.id === id)?.name ?? '—'

  if (view === 'limits') return (
    <Sheet title={title} onClose={onClose} size="wide">
      {budget && <div className="stats">
        <div><div className="score">{rub(budget.spent)}</div><div className="muted small">потрачено в этом месяце{budget.budget ? ` из ${rub(budget.budget)}` : ''}</div>
          {budget.budget > 0 && <div style={{ marginTop: 10 }}><BudgetBar b={budget} /></div>}</div>
        <div><div className="score">{usage ? usage.total.calls : '—'}</div><div className="muted small">{usage ? plural(usage.total.calls, 'вызов', 'вызова', 'вызовов') : 'вызовов'} модели</div></div>
        <div><div className="score">{usage ? tokens(usage.total.tokens_in + usage.total.tokens_out) : '—'}</div><div className="muted small">токенов: вход и выход</div></div>
      </div>}

      <section className="stack-s">
        <h2>Ограничения</h2>
        <div className="ai-limits">
          <label className="field">Сколько можно потратить в месяц, ₽
            <input type="number" min={0} value={limits.monthly_budget} onChange={(e) => { setLimits({ ...limits, monthly_budget: Math.max(0, Number(e.target.value) || 0) }) }} />
            <span className="muted small">0 — без ограничения. Когда сумма потрачена, новые резюме не оцениваются до следующего месяца.</span>
          </label>
          <label className="field">Предупредить, когда потрачено, %
            <input type="number" min={1} max={100} value={limits.warn_percent} onChange={(e) => { setLimits({ ...limits, warn_percent: Math.min(100, Math.max(1, Number(e.target.value) || 80)) }) }} />
            <span className="muted small">Предупреждение увидят все пользователи.</span>
          </label>
          <label className="field">Сколько резюме один человек может оценить за сутки
            <input type="number" min={0} value={limits.user_daily_limit} onChange={(e) => { setLimits({ ...limits, user_daily_limit: Math.max(0, Number(e.target.value) || 0) }) }} />
            <span className="muted small">0 — без ограничения. Считаются и новые резюме, и повторные оценки.</span>
          </label>
        </div>
      </section>

      {models.length > 0 && <section className="stack-s">
        <h2>Цены моделей</h2>
        <p className="muted small">Сколько рублей провайдер берёт за 1 млн токенов — смотрите в его тарифах. Нужно, чтобы программа считала расход в рублях. Можно не заполнять.</p>
        <table className="users ai-prices">
          <thead><tr><th>Модель</th><th>Текст, который отправляем, ₽</th><th>Ответ модели, ₽</th></tr></thead>
          <tbody>{models.map((m) => {
            const p = prices[m] ?? { in: 0, out: 0 }
            const set = (k: keyof AIPrice, v: string) => { setPrices({ ...prices, [m]: { ...p, [k]: Math.max(0, Number(v) || 0) } }) }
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

      {usage && usage.total.calls > 0 && <section className="stack-s">
        <h2>Расход за {new Date(usage.month + '-01').toLocaleString('ru-RU', { month: 'long', year: 'numeric' })}</h2>
        <UsageTable title="Модель" rows={usage.by_model} />
        <UsageTable title="Задача" rows={usage.by_task.map((r) => ({ ...r, key: TASKS[r.key] ?? r.key }))} />
        <UsageTable title="Пользователь" rows={usage.by_user} />
      </section>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )

  return (
    <Sheet title={title} onClose={onClose} size="wide">
      <div className={own ? 'ok-box' : 'notice n-info'}>
        {own
          ? <>ИИ подключён: {ROLES.filter((r) => s.roles[r.id]).map((r) => `${r.label.toLowerCase()} модель — ${providerName(s.roles[r.id]!.provider_id)} · ${s.roles[r.id]!.model}`).join('; ')}.</>
          : Object.keys(s.server_roles).length === 0
            ? <span><b>ИИ не подключён.</b> Резюме не оцениваются. Нажмите «Добавить провайдера» ниже — это пара минут.</span>
            : demo
            ? <span><b>Сейчас работает демонстрационный режим.</b> Он сверяет резюме с требованиями по ключевым словам, без нейросети, поэтому оценки приблизительные. Для настоящего анализа нажмите «Добавить провайдера» ниже.</span>
            : <>Сейчас работают {builtIn}: {Object.entries(s.server_roles).map(([k, v]) => `${ROLES.find((r) => r.id === k)?.label.toLowerCase() ?? k} — ${v.provider} · ${v.model}`).join('; ')}. Чтобы платить своему провайдеру и видеть расход в рублях, нажмите «Добавить провайдера» ниже.</>}
      </div>

      <AccountsSection providers={s.providers} catalog={catalog} secretReady={s.secret_ready}
        onChanged={() => { setLists({}); reloadProviders() }}
        onConnected={() => { setLists({}); api.aiSettings().then(apply).catch(fail) }} onError={setError} />

      <section className="stack-s">
          <h2>Куда можно отправлять резюме</h2>
          <div className="seg-pick" role="radiogroup" aria-label="Куда можно отправлять резюме">
            {([['ru_only', 'Только в Россию', 'зарубежные сервисы не получают резюме, даже без имён и контактов (152-ФЗ)'],
               ['any', 'В любую страну', 'только если передача данных за границу у вас оформлена по закону']] as const).map(([id, label, hint]) => (
              <button key={id} role="radio" aria-checked={policy === id} className={policy === id ? 'on' : ''}
                onClick={() => { setPolicy(id) }}>
                <span className="b">{label}</span><span className="small muted">{hint}</span>
              </button>
            ))}
          </div>
      </section>

      <section className="stack-s">
        <h2>Какие модели что делают</h2>
        <p className="muted small" style={{ margin: 0 }}>При подключении программа выбирает модели сама. Меняйте здесь, только если хотите другие.</p>
        <div className="seg-pick" role="radiogroup" aria-label="Как распределять задачи">
          {PRESETS.map((p) => (
            <button key={p.id} role="radio" aria-checked={preset === p.id} className={preset === p.id ? 'on' : ''}
              onClick={() => { setPreset(p.id) }}>
              <span className="b">{p.label}</span><span className="small muted">{p.hint}</span>
            </button>
          ))}
        </div>
        <table className="users ai-roles">
          <thead><tr><th>Модель</th><th>Провайдер</th><th>Название модели</th><th /></tr></thead>
          <tbody>{ROLES.map((r) => {
            const cur = roles[r.id]
            const t = tests[r.id]
            return (
              <tr key={r.id}>
                <td><div className="b">{r.label}</div><div className="muted small">{r.hint}</div></td>
                <td>
                  <select aria-label={`Провайдер: ${r.label}`} value={cur?.provider_id ?? ''} onChange={(e) => setRole(r.id, { provider_id: e.target.value })}>
                    <option value="">{r.id === 'fallback' ? 'не нужна' : local ? 'встроенная' : 'модель сервера'}</option>
                    {s.providers.map((p) => {
                      const blocked = policy === 'ru_only' && p.region === 'foreign'
                      return <option key={p.id} value={p.id} disabled={blocked}>{p.name}{blocked ? ' (за рубежом)' : p.status === 'down' ? ' (недоступен)' : ''}</option>
                    })}
                  </select>
                </td>
                <td><ModelPicker role={r.label} value={cur?.model ?? ''} disabled={!cur?.provider_id}
                  list={cur?.provider_id ? lists[cur.provider_id] : undefined}
                  hint={cur?.provider_id ? templateOf(catalog, s.providers.find((p) => p.id === cur.provider_id) ?? { template: '', kind: 'openai_compatible' })?.model_hint : undefined}
                  onReload={() => cur?.provider_id && loadModels(cur.provider_id, true)}
                  onChange={(model) => setRole(r.id, { model })} /></td>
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
      {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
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
        ? <ModelSelect key={models.join('|')} label={`Модель: ${role}`} value={value} models={models} onChange={onChange} disabled={disabled} />
        : <input aria-label={`Модель: ${role}`} disabled={disabled} value={value} placeholder={hint || 'название модели'} className="mono"
          onChange={(e) => onChange(e.target.value)} />}
      {!disabled && <span className="muted small">
        {list === 'run' ? 'Загружаю список моделей…'
          : list && !list.ok ? <span className="tag-bad-fg">{list.message}</span>
          : list && models.length ? `${models.length} ${plural(models.length, 'модель', 'модели', 'моделей')} у провайдера`
          : list ? list.message : null}
        {list && list !== 'run' && <> <button type="button" className="btn-link small" onClick={onReload}>Обновить список</button></>}
      </span>}
    </div>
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

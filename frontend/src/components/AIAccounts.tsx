import { useState } from 'react'
import { api } from '../api'
import type { AICatalog, AIProvider, AIProviderIn, AITemplate } from '../types'
import { Sheet, SheetMode, useConfirm } from './Overlay'

const STATUS: Record<AIProvider['status'], { label: string; cls: string }> = {
  ok: { label: 'отвечает', cls: 'bd-good' }, down: { label: 'недоступна', cls: 'bd-bad' }, unknown: { label: 'не проверялась', cls: 'bd-unk' },
}

export function templateOf(cat: AICatalog | null, p: Pick<AIProvider, 'template' | 'kind'>): AITemplate | undefined {
  if (!cat) return undefined
  return cat.templates.find((t) => t.id === p.template) ?? (p.kind === 'gigachat' ? cat.templates.find((t) => t.id === 'gigachat') : undefined)
}

function draftFrom(t: AITemplate, taken: string[]): AIProviderIn {
  // Вторая учётная запись того же провайдера получает номер в названии, чтобы их различать в ролях.
  let name = t.title
  for (let i = 2; taken.includes(name); i++) name = `${t.title} ${i}`
  return {
    name, base_url: t.base_url, api_key: '', region: t.region, max_concurrency: 4, json_mode: t.json_mode,
    kind: t.kind, template: t.id,
    options: t.options.scope ? { scope: t.options.scope.default } : {},
  }
}

export function AccountsSection({ providers, catalog, secretReady, onChanged, onError }: {
  providers: AIProvider[]; catalog: AICatalog | null; secretReady: boolean
  onChanged: () => void; onError: (m: string) => void
}) {
  const ask = useConfirm()
  const [dialog, setDialog] = useState<{ id: string | null; draft: AIProviderIn; template?: AITemplate } | 'pick' | null>(null)
  const names = providers.map((p) => p.name)

  const edit = (p: AIProvider) => setDialog({
    id: p.id, template: templateOf(catalog, p),
    draft: { name: p.name, base_url: p.base_url, api_key: '', region: p.region, max_concurrency: p.max_concurrency,
             json_mode: p.json_mode, kind: p.kind, template: p.template, options: p.options ?? {} },
  })
  const another = (p: AIProvider) => {
    const t = templateOf(catalog, p)
    if (t) setDialog({ id: null, template: t, draft: { ...draftFrom(t, names), base_url: p.base_url, region: p.region } })
  }
  const remove = async (p: AIProvider) => {
    if (!await ask({ title: `Удалить учётную запись «${p.name}»?`, text: 'Ключ доступа будет удалён. Роли, которые её используют, нужно будет перенастроить.', ok: 'Удалить', danger: true })) return
    try { await api.deleteAiProvider(p.id); onChanged() } catch (e) { onError((e as Error).message) }
  }

  return (
    <section className="stack-s">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>Учётные записи провайдеров</h2>
        <button className="btn primary" disabled={!catalog} onClick={() => setDialog('pick')}>Добавить учётную запись</button>
      </div>
      <p className="muted small">У одного провайдера может быть несколько учётных записей, например разные ключи для отделов или резервная. Ключи хранятся зашифрованными и после сохранения не показываются. Доступность проверяется каждые 5 минут.</p>
      {!secretReady && <div className="notice n-warn">На сервере не задан HRA_SECRET_KEY, поэтому ключи сохранить нельзя. Его задаёт тот, кто разворачивал сервер (см. docs/DEPLOY.md).</div>}
      {providers.length === 0
        ? <div className="empty small">Учётных записей пока нет: анализы идут через встроенные модели (см. выше).</div>
        : <table className="users ai-accounts">
          <thead><tr><th>Учётная запись</th><th>Подключение</th><th>Ключ</th><th>Данные</th><th>Состояние</th><th /></tr></thead>
          <tbody>{providers.map((p) => {
            const t = templateOf(catalog, p)
            return (
              <tr key={p.id}>
                <td><div className="b">{p.name}</div><div className="muted small">{t ? [t.title, t.vendor].filter(Boolean).join(' · ') : 'OpenAI-совместимый'}</div></td>
                <td className="small"><div className="mono">{p.base_url}</div>
                  {p.kind === 'gigachat' && p.options?.scope && <div className="muted">{t?.options.scope?.choices.find((c) => c.value === p.options.scope)?.label ?? p.options.scope}</div>}
                  {p.options?.folder_id && <div className="muted">каталог {p.options.folder_id}</div>}</td>
                <td className="small">{p.has_key ? (p.key_hint ? `••••${p.key_hint}` : 'задан') : <span className="muted">без ключа</span>}</td>
                <td className="small">{p.region === 'ru' ? 'в России' : 'за рубежом'}</td>
                <td className="small">
                  <span className={`badge ${STATUS[p.status].cls}`} title={p.status_error || undefined}>{STATUS[p.status].label}</span>
                  {p.status === 'down' && p.status_error && <div className="muted small">{p.status_error}</div>}
                </td>
                <td className="act"><div className="acts">
                  <button className="btn-link" onClick={() => edit(p)}>Изменить</button>
                  {t && <button className="btn-link" onClick={() => another(p)} title="Ещё одна учётная запись этого провайдера">Ещё ключ</button>}
                  <button className="btn-link tag-bad-fg" onClick={() => remove(p)}>Удалить</button>
                </div></td>
              </tr>
            )
          })}</tbody>
        </table>}
      {dialog && catalog && <SheetMode.Provider value="modal">
        {dialog === 'pick'
          ? <TemplatePicker catalog={catalog} onClose={() => setDialog(null)}
              onPick={(t) => setDialog({ id: null, template: t, draft: draftFrom(t, names) })} />
          : <AccountDialog catalog={catalog} {...dialog} onClose={() => setDialog(null)}
              onSaved={() => { setDialog(null); onChanged() }} />}
      </SheetMode.Provider>}
    </section>
  )
}

function TemplatePicker({ catalog, onPick, onClose }: { catalog: AICatalog; onPick: (t: AITemplate) => void; onClose: () => void }) {
  return (
    <Sheet title="Какой провайдер подключить?" onClose={onClose}>
      <div className="tpl-grid">
        {catalog.templates.map((t, i) => (
          <button key={t.id} className="tpl" onClick={() => onPick(t)} data-autofocus={i === 0 ? '' : undefined}>
            <span className="b">{t.title}</span>
            <span className="muted small">{t.vendor || 'любой API в формате OpenAI'}</span>
            {t.private && !catalog.private_hosts && <span className="badge bd-mid">нужна настройка сервера</span>}
          </button>
        ))}
      </div>
    </Sheet>
  )
}

function AccountDialog({ catalog, id, draft: initial, template, onClose, onSaved }: {
  catalog: AICatalog; id: string | null; draft: AIProviderIn; template?: AITemplate
  onClose: () => void; onSaved: () => void
}) {
  const [d, setD] = useState<AIProviderIn>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [more, setMore] = useState(!template || template.id === 'custom')
  const t = template
  const set = (patch: Partial<AIProviderIn>) => setD({ ...d, ...patch })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      if (id) await api.updateAiProvider(id, d)
      else await api.addAiProvider(d)
      onSaved()
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  const title = id ? `Учётная запись «${initial.name}»` : `Новая учётная запись${t && t.id !== 'custom' ? `: ${t.title}` : ''}`
  return (
    <Sheet title={title} onClose={onClose} foot={<>
      <button type="button" className="btn" onClick={onClose}>Отмена</button>
      <button className="btn primary" form="ai-account" disabled={busy}>{busy ? 'Сохраняю…' : id ? 'Сохранить' : 'Добавить'}</button>
    </>}>
      <form id="ai-account" className="stack-s" onSubmit={submit}>
        <label className="field">Название
          <input required maxLength={64} value={d.name} onChange={(e) => set({ name: e.target.value })} data-autofocus="" />
          <span className="muted small">Так учётная запись будет подписана при выборе модели для роли.</span>
        </label>
        <label className="field">{t?.key_label || 'API-ключ'}
          <input type="password" autoComplete="off" value={d.api_key} placeholder={id ? 'пусто — оставить прежний' : ''}
            onChange={(e) => set({ api_key: e.target.value })} />
          {t?.key_help && <span className="muted small">{t.key_help}</span>}
        </label>
        {t?.options.scope && <fieldset className="field">
          <legend>{t.options.scope.label}</legend>
          <div className="seg-pick" role="radiogroup" aria-label={t.options.scope.label}>
            {t.options.scope.choices.map((c) => (
              <button type="button" key={c.value} role="radio" aria-checked={d.options.scope === c.value}
                className={d.options.scope === c.value ? 'on' : ''} onClick={() => set({ options: { ...d.options, scope: c.value } })}>
                <span className="b">{c.label}</span><span className="small muted mono">{c.value}</span>
              </button>
            ))}
          </div>
        </fieldset>}
        {t?.options.folder_id && <label className="field">{t.options.folder_id.label}
          <input value={d.options.folder_id ?? ''} placeholder={t.options.folder_id.placeholder} pattern="[a-z0-9]{1,64}"
            onChange={(e) => set({ options: { ...d.options, folder_id: e.target.value.trim() } })} />
          <span className="muted small">Каталог Yandex Cloud, в котором тарифицируются запросы.</span>
        </label>}
        {t?.note && <div className="notice n-info small">{t.note}</div>}
        {t?.private && !catalog.private_hosts && <div className="notice n-warn small">Сейчас сервер не разрешает адреса во внутренней сети и по http. Добавить такую учётную запись получится после того, как администратор сервера включит HRA_AI_ALLOW_PRIVATE_HOSTS.</div>}
        <button type="button" className="btn-link" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Скрыть подробности подключения' : 'Подробности подключения'}</button>
        {more && <div className="stack-s">
          <label className="field">Адрес API
            <input required value={d.base_url} onChange={(e) => set({ base_url: e.target.value })} className="mono" />
          </label>
          <div className="ai-prov-more">
            <label className="small">Где обрабатываются данные
              <select value={d.region} onChange={(e) => set({ region: e.target.value as AIProviderIn['region'] })}>
                <option value="">определить по адресу</option>
                <option value="ru">в России</option>
                <option value="foreign">за рубежом</option>
              </select>
            </label>
            <label className="small">Запросов одновременно
              <input type="number" min={1} max={64} value={d.max_concurrency} style={{ width: 80 }}
                onChange={(e) => set({ max_concurrency: Math.min(64, Math.max(1, Number(e.target.value) || 1)) })} />
            </label>
            {t?.id !== 'gigachat' && <label className="small check">
              <input type="checkbox" checked={d.json_mode} onChange={(e) => set({ json_mode: e.target.checked })} />
              Режим JSON (выключите, если провайдер его не поддерживает)
            </label>}
          </div>
        </div>}
        {error && <p className="error-box" role="alert">{error}</p>}
      </form>
    </Sheet>
  )
}

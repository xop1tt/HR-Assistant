import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { useState } from 'react'
import { api } from '../api'
import type { AICatalog, AIProvider, AIProviderIn, AITemplate } from '../types'
import { ConnectFlow } from './AIConnect'
import { Sheet, SheetMode, useConfirm } from './Overlay'

const STATUS: Record<AIProvider['status'], { label: string; cls: string }> = {
  ok: { label: tr('работает'), cls: 'bd-good' }, down: { label: tr('не отвечает'), cls: 'bd-bad' }, unknown: { label: tr('ещё не проверяли'), cls: 'bd-unk' },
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

export function AccountsSection({ providers, catalog, secretReady, onChanged, onConnected, onError }: {
  providers: AIProvider[]; catalog: AICatalog | null; secretReady: boolean
  onChanged: () => void; onConnected: () => void; onError: (m: string) => void
}) {
  const ask = useConfirm()
  // connect — пошаговое подключение; pick и форма — «Добавить вручную» и изменение уже подключённого.
  const [dialog, setDialog] = useState<{ id: string | null; draft: AIProviderIn; template?: AITemplate } | 'pick' | 'connect' | null>(null)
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
    if (!await ask({ title: tr`Отключить «${p.name}»?`, text: tr('Ключ удалится из программы. Если этот провайдер сейчас анализирует резюме, сначала выберите другого в разделе «Какие модели что делают».'), ok: tr('Отключить'), danger: true })) return
    try { await api.deleteAiProvider(p.id); onChanged() } catch (e) { onError((e as Error).message) }
  }

  return (
    <section data-set="providers" className="stack-s">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{tr('Провайдеры ИИ')}<Info about={tr('Провайдер и ключ')} text={HELP.provider} /></h2>
        <button className="btn primary" disabled={!catalog} onClick={() => setDialog('connect')}>{tr('Добавить провайдера')}</button>
      </div>
      {!secretReady && <div className="notice n-warn">{tr('Ключи пока негде хранить: на сервере не задан HRA_SECRET_KEY. Его задаёт тот, кто устанавливал сервер (см. «Установка на сервер» в wiki проекта).')}</div>}
      {providers.length === 0
        ? null
        : <table className="users ai-accounts">
          <thead><tr><th>{tr('Провайдер')}</th><th>{tr('Адрес')}</th><th>{tr('Ключ')}</th><th>{tr('Где обрабатываются данные')}</th><th>{tr('Связь')}</th><th /></tr></thead>
          <tbody>{providers.map((p) => {
            const t = templateOf(catalog, p)
            return (
              <tr key={p.id}>
                <td><div className="b">{p.name}</div><div className="muted small">{t ? [t.title, t.vendor].filter(Boolean).join(' · ') : tr('OpenAI-совместимый')}</div></td>
                <td className="small"><div className="mono">{p.base_url}</div>
                  {p.kind === 'gigachat' && p.options?.scope && <div className="muted">{t?.options.scope?.choices.find((c) => c.value === p.options.scope)?.label ?? p.options.scope}</div>}
                  {p.options?.folder_id && <div className="muted">{tr`каталог ${p.options.folder_id}`}</div>}</td>
                <td className="small">{p.has_key ? (p.key_hint ? `••••${p.key_hint}` : tr('есть')) : <span className="muted">{tr('без ключа')}</span>}</td>
                <td className="small">{p.region === 'ru' ? tr('в России') : tr('за рубежом')}</td>
                <td className="small">
                  <span className={`badge ${STATUS[p.status].cls}`} title={p.status_error || undefined}>{STATUS[p.status].label}</span>
                  {p.status === 'down' && p.status_error && <div className="muted small">{p.status_error}</div>}
                </td>
                <td className="act"><div className="acts">
                  <button className="btn-link" onClick={() => edit(p)}>{tr('Изменить')}</button>
                  {t && <button className="btn-link" onClick={() => another(p)} title={tr('Добавить ещё один ключ этого же провайдера, например для другого отдела')}>{tr('Ещё ключ')}</button>}
                  <button className="btn-link tag-bad-fg" onClick={() => remove(p)}>{tr('Отключить')}</button>
                </div></td>
              </tr>
            )
          })}</tbody>
        </table>}
      {dialog && catalog && <SheetMode.Provider value="modal">
        {dialog === 'connect'
          ? <Sheet title={tr('Добавить провайдера')} onClose={() => setDialog(null)}>
            <ConnectFlow catalog={catalog} onCancel={() => setDialog(null)}
              onConnected={() => { setDialog(null); onConnected() }} />
            <button type="button" className="btn-link small" onClick={() => setDialog('pick')}>{tr('Заполнить все поля вручную')}</button>
          </Sheet>
          : dialog === 'pick'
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
    <Sheet title={tr('Какой провайдер добавить вручную?')} onClose={onClose}>
      <div className="tpl-grid">
        {catalog.templates.map((t, i) => (
          <button key={t.id} className="tpl" onClick={() => onPick(t)} data-autofocus={i === 0 ? '' : undefined}>
            <span className="b">{t.title}</span>
            <span className="muted small">{t.vendor || tr('любой сервис с API в формате OpenAI')}</span>
            {t.private && !catalog.private_hosts && <span className="badge bd-mid">{tr('нужна настройка сервера')}</span>}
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
  const [more, setMore] = useState(!template || template.id === 'custom' || !!template.sample_url)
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

  const title = id ? tr`Провайдер «${initial.name}»` : tr`Новый провайдер${t && t.id !== 'custom' ? `: ${t.title}` : ''}`
  return (
    <Sheet title={title} onClose={onClose} foot={<>
      <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
      <button type="submit" className="btn primary" form="ai-account" disabled={busy}>{busy ? tr('Сохраняю…') : id ? tr('Сохранить') : tr('Добавить')}</button>
    </>}>
      <form id="ai-account" className="stack-s" onSubmit={submit}>
        <label className="field">{tr('Название в списке')}
          <input required maxLength={64} value={d.name} onChange={(e) => set({ name: e.target.value })} data-autofocus="" />
        </label>
        <label className="field">{t?.key_label || tr('Ключ')}
          <input type="password" autoComplete="off" value={d.api_key} placeholder={id ? tr('оставьте пустым, чтобы не менять') : ''}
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
          <span className="muted small">{t.options.folder_id.help || tr('Код каталога Яндекс Облака, начинается с b1g.')}</span>
        </label>}
        {t?.note && <div className="notice n-info small">{t.note}</div>}
        {t?.private && !catalog.private_hosts && <div className="notice n-warn small">{tr('Сервер программы пока не разрешает адреса внутри сети компании и адреса на http. Попросите администратора включить HRA_AI_ALLOW_PRIVATE_HOSTS.')}</div>}
        <button type="button" className="btn-link" aria-expanded={more} onClick={() => setMore(!more)}>{more ? tr('Скрыть настройки для опытных') : tr('Для опытных')}</button>
        {more && <div className="stack-s">
          <label className="field">{tr('Адрес API (куда программа отправляет запросы)')}
            <input required value={d.base_url} onChange={(e) => set({ base_url: e.target.value })} className="mono" placeholder={t?.sample_url ?? 'https://…/v1'} />
          </label>
          <div className="ai-prov-more">
            <label className="small">{tr('Где провайдер обрабатывает данные')}
              <select value={d.region} onChange={(e) => set({ region: e.target.value as AIProviderIn['region'] })}>
                <option value="">{tr('понять по адресу')}</option>
                <option value="ru">{tr('в России')}</option>
                <option value="foreign">{tr('за рубежом')}</option>
              </select>
            </label>
            <label className="small">{tr('Сколько резюме разбирать одновременно')}
              <input type="number" min={1} max={64} value={d.max_concurrency} style={{ width: 80 }}
                onChange={(e) => set({ max_concurrency: Math.min(64, Math.max(1, Number(e.target.value) || 1)) })} />
            </label>
            {t?.id !== 'gigachat' && <label className="small check">
              <input type="checkbox" checked={d.json_mode} onChange={(e) => set({ json_mode: e.target.checked })} />
              {tr('Просить ответ в формате JSON (выключите, если провайдер выдаёт ошибку)')}
            </label>}
          </div>
        </div>}
        {error && <p className="error-box" role="alert">{error}</p>}
      </form>
    </Sheet>
  )
}

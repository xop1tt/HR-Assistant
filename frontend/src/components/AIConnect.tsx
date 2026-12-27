import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { desktopCommand, isDesktop } from '../desktop'
import type { AICatalog, AIQuickConnectOut, AITemplate } from '../types'
import { Icon } from './Icon'

// Подключение провайдера ИИ в пару шагов: выбрать провайдера → получить ключ на его сайте →
// вернуться (ключ подставится из буфера обмена сам) → «Подключить». Программа сама проверяет ключ,
// выбирает модели и сразу начинает анализировать резюме. Тот же компонент — в настройках и в мастере
// первой настройки.

type Field = NonNullable<AIQuickConnectOut['field']>
const ORDER = ['gigachat', 'yandex', 'cloudru', 'ollama', 'vllm', 'custom']

const FOLDER = /^b1g[a-z0-9]{10,61}$/

function keyLooksRight(t: AITemplate, text: string): boolean {
  if (!t.key_pattern || !text || text.length > 4096 || /\s/.test(text)) return false
  try { return new RegExp(t.key_pattern).test(text) } catch { return false }
}

/** Прочитать буфер обмена, не беспокоя человека без нужды: без вопроса — только если доступ уже разрешён. */
async function readClipboard(ask: boolean): Promise<string | null> {
  if (!navigator.clipboard?.readText) return null
  if (!ask) {
    try {
      const st = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })
      if (st.state !== 'granted') return null
    } catch { return null }
  }
  try { return (await navigator.clipboard.readText()).trim() } catch { return null }
}

export function ConnectFlow({ catalog, onConnected, onCancel, cancelLabel = 'Отмена', showResult = true }: {
  catalog: AICatalog; onConnected: (r: AIQuickConnectOut) => void; onCancel?: () => void; cancelLabel?: string
  // false — сразу отдать результат: его покажет тот, кто вызвал (мастер первой настройки).
  showResult?: boolean
}) {
  const [tpl, setTpl] = useState<AITemplate | null>(null)
  const [done, setDone] = useState<AIQuickConnectOut | null>(null)
  const pick = (t: AITemplate | null) => { setTpl(t); setDone(null) }

  if (done) return <Connected result={done} onDone={() => onConnected(done)} />
  if (!tpl) return <Picker catalog={catalog} onPick={pick} onCancel={onCancel} cancelLabel={cancelLabel} />
  return <KeyStep key={tpl.id} catalog={catalog} tpl={tpl} onBack={() => pick(null)}
    onConnected={(r) => showResult ? setDone(r) : onConnected(r)} />
}

function Picker({ catalog, onPick, onCancel, cancelLabel }: {
  catalog: AICatalog; onPick: (t: AITemplate) => void; onCancel?: () => void; cancelLabel: string
}) {
  const list = [...catalog.templates].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
  return (
    <div className="stack-s connect">
      <p className="muted" style={{ margin: 0 }}>Выберите, чья нейросеть будет читать резюме. Если не знаете, что выбрать, начните с GigaChat или YandexGPT: оба работают в России.</p>
      <div className="tpl-grid">
        {list.map((t, i) => (
          <button key={t.id} type="button" className="tpl" onClick={() => onPick(t)} data-autofocus={i === 0 ? '' : undefined}>
            <span className="b">{t.title}</span>
            {t.vendor && <span className="muted small">{t.vendor}</span>}
            {t.blurb && <span className="small">{t.blurb}</span>}
            {t.private && !catalog.private_hosts && <span className="badge bd-mid">нужна настройка сервера</span>}
          </button>
        ))}
      </div>
      {onCancel && <div className="row connect-actions"><span className="grow" /><button type="button" className="btn" onClick={onCancel}>{cancelLabel}</button></div>}
    </div>
  )
}

function KeyStep({ catalog, tpl, onBack, onConnected }: {
  catalog: AICatalog; tpl: AITemplate; onBack: () => void; onConnected: (r: AIQuickConnectOut) => void
}) {
  const [key, setKey] = useState('')
  const [scope, setScope] = useState(tpl.options.scope?.default ?? '')
  const [folder, setFolder] = useState('')
  const own = !!tpl.private || tpl.id === 'custom'
  // Для своего сервера адрес вводит человек; шаблонное «адрес-сервера» — только подсказка.
  const [url, setUrl] = useState(own && /адрес-сервера/.test(tpl.base_url) ? '' : tpl.base_url)
  const [name, setName] = useState('')
  const [useNow, setUseNow] = useState(true)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<{ field: Field; message: string } | null>(null)
  const [hint, setHint] = useState('')
  const opened = useRef(false)
  const keyRef = useRef('')
  keyRef.current = key
  const folderRef = useRef('')
  folderRef.current = folder
  const needsKey = tpl.needs_key !== false
  const desktop = isDesktop()

  // Окно ключа в программе: скопированное там приходит сюда. Ключ — в поле ключа, код каталога
  // Яндекса — в своё поле; когда всё нужное есть, окно ключа закрывается.
  useEffect(() => {
    if (!desktop) return
    window.__hraDesktopKey = (text: string) => {
      const t = String(text || '').trim()
      let got = false
      if (keyLooksRight(tpl, t)) { keyRef.current = t; setKey(t); got = true }
      else if (tpl.options.folder_id && FOLDER.test(t)) { folderRef.current = t; setFolder(t); got = true }
      if (!got) return
      setErr(null)
      const ready = !!keyRef.current && (!tpl.options.folder_id || !!folderRef.current)
      setHint(ready ? 'Всё получено со страницы провайдера. Осталось нажать «Подключить».'
        : tpl.options.folder_id && !folderRef.current ? 'Ключ получен. Теперь скопируйте там код каталога (начинается с b1g) или впишите его ниже.'
          : 'Код каталога получен. Теперь скопируйте ключ.')
      if (ready) void desktopCommand('browse-close')
    }
    return () => { delete window.__hraDesktopKey }
  }, [tpl, desktop])

  const openKeyPage = async (e: React.MouseEvent) => {
    opened.current = true
    if (!desktop || !tpl.key_url) return
    e.preventDefault()
    // Старая версия программы не знает окна ключа — тогда страница откроется в браузере.
    const fail = await desktopCommand('browse', { url: tpl.key_url })
    if (fail) window.open(tpl.key_url, '_blank', 'noopener')
  }

  // Вернулись в программу со страницы провайдера — берём ключ из буфера обмена, если он похож на ключ.
  useEffect(() => {
    if (!tpl.key_pattern) return
    const grab = async () => {
      if (keyRef.current || document.visibilityState !== 'visible') return
      const text = await readClipboard(opened.current)
      if (text && !keyRef.current && keyLooksRight(tpl, text)) {
        setKey(text); setErr(null)
        setHint('Ключ подставлен из буфера обмена. Осталось нажать «Подключить».')
      }
    }
    void grab()
    window.addEventListener('focus', grab)
    document.addEventListener('visibilitychange', grab)
    return () => { window.removeEventListener('focus', grab); document.removeEventListener('visibilitychange', grab) }
  }, [tpl])

  const paste = async () => {
    const text = await readClipboard(true)
    if (text === null) { setHint('Программе не дали доступ к буферу обмена. Нажмите в поле ключа и вставьте его сочетанием Ctrl+V.'); return }
    if (!text) { setHint('В буфере обмена пусто. Скопируйте ключ на странице провайдера.'); return }
    setKey(text); setErr(null)
    setHint(tpl.key_pattern && !keyLooksRight(tpl, text) ? 'Вставлено. Это не похоже на ключ этого провайдера: проверьте, что скопировали именно ключ.' : 'Ключ вставлен.')
  }

  const connect = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setErr(null)
    try {
      const options: Record<string, string> = {}
      if (tpl.options.scope) options.scope = scope
      if (tpl.options.folder_id) options.folder_id = folder.trim()
      const r = await api.aiQuickConnect({ template: tpl.id, api_key: key.trim(), options,
        base_url: url.trim() !== tpl.base_url ? url.trim() : '', name: name.trim(), use_now: useNow })
      if (r.ok) onConnected(r)
      else setErr({ field: r.field || '', message: r.message })
    } catch (e2) { setErr({ field: '', message: (e2 as Error).message }) } finally { setBusy(false) }
  }

  const fieldErr = (f: Field) => err?.field === f ? <span className="tag-bad-fg small" role="alert">{err.message}</span> : null
  // Ошибка показывается у своего поля, если оно на экране; иначе — общей плашкой над кнопкой.
  const shownAt = (f: Field) => f === 'key' || (f === 'url' && (own || more)) || (f === 'scope' && !!tpl.options.scope)
    || (f === 'folder_id' && !!tpl.options.folder_id)
  const n = tpl.key_url ? 2 : 1
  return (
    <form className="stack-s connect" onSubmit={connect}>
      <div className="row connect-head">
        <div className="grow"><div className="b">{tpl.title}</div>{tpl.vendor && <div className="muted small">{tpl.vendor}</div>}</div>
        <button type="button" className="btn-link" onClick={onBack}>Выбрать другого</button>
      </div>

      {tpl.key_url && <section className="connect-step">
        <h3><span className="num">1</span>Получите ключ на сайте {tpl.title}</h3>
        {tpl.key_steps && <ol className="connect-howto">{tpl.key_steps.map((s) => <li key={s}>{s}</li>)}</ol>}
        <a className="btn primary" href={tpl.key_url} target="_blank" rel="noopener noreferrer"
          onClick={openKeyPage}><Icon name="external" />Открыть страницу ключа</a>
        <span className="muted small">{desktop
          ? 'Страница откроется окном программы. Нажмите там «Копировать» у ключа — он сразу появится здесь.'
          : 'Страница откроется в браузере. Когда скопируете ключ и вернётесь сюда, он подставится сам.'}</span>
        {desktop && <a className="btn-link small" href={tpl.key_url} target="_blank" rel="noopener noreferrer"
          onClick={() => { opened.current = true }}>Открыть в обычном браузере</a>}
      </section>}

      <section className="connect-step">
        <h3><span className="num">{n}</span>{needsKey ? 'Вставьте ключ' : own ? 'Укажите, где работает нейросеть' : 'Подключите'}</h3>
        {own && <label className="field">Адрес сервера
          <input required value={url} onChange={(e) => setUrl(e.target.value)} className="mono" spellCheck={false}
            placeholder={/адрес-сервера/.test(tpl.base_url) ? tpl.base_url.replace('адрес-сервера', '192.168.1.10') : 'https://…/v1'} />
          <span className="muted small">{tpl.id === 'custom' ? 'Адрес API из документации сервиса, обычно заканчивается на /v1.' : 'Его подскажет администратор. Если нейросеть на этом компьютере — localhost.'}</span>
          {fieldErr('url')}
        </label>}
        <label className="field">{tpl.key_label || 'Ключ'}{!needsKey && <span className="muted small"> (если есть)</span>}
          <div className="row" style={{ gap: 8 }}>
            <input className="grow mono" type="password" autoComplete="off" spellCheck={false} value={key} required={needsKey}
              onChange={(e) => { setKey(e.target.value); setHint('') }} data-autofocus={tpl.key_url ? undefined : ''} />
            <button type="button" className="btn" onClick={paste}>Вставить</button>
          </div>
          {tpl.key_help && <span className="muted small">{tpl.key_help}</span>}
          {hint && <span className="small tag-good-fg" role="status">{hint}</span>}
          {fieldErr('key')}
        </label>
        {tpl.options.scope && <fieldset className="field">
          <legend>{tpl.options.scope.label}</legend>
          <div className="seg-pick" role="radiogroup" aria-label={tpl.options.scope.label}>
            {tpl.options.scope.choices.map((c) => (
              <button type="button" key={c.value} role="radio" aria-checked={scope === c.value}
                className={scope === c.value ? 'on' : ''} onClick={() => setScope(c.value)}>
                <span className="b">{c.label}</span>
              </button>
            ))}
          </div>
          <span className="muted small">Это написано в личном кабинете GigaChat. Если не уверены, оставьте «Я сам».</span>
          {fieldErr('scope')}
        </fieldset>}
        {tpl.options.folder_id && <label className="field">{tpl.options.folder_id.label}
          <input required value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={tpl.options.folder_id.placeholder} spellCheck={false} />
          {tpl.options.folder_id.help && <span className="muted small">{tpl.options.folder_id.help}</span>}
          {fieldErr('folder_id')}
        </label>}
        {tpl.private && !catalog.private_hosts && <div className="notice n-warn small">Сервер программы пока не разрешает адреса внутри сети компании. Попросите администратора включить HRA_AI_ALLOW_PRIVATE_HOSTS.</div>}
      </section>

      <button type="button" className="btn-link" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Скрыть настройки для опытных' : 'Для опытных'}</button>
      {more && <div className="stack-s connect-more">
        <label className="field">Название в списке
          <input maxLength={64} value={name} onChange={(e) => setName(e.target.value)} placeholder={tpl.title} />
          <span className="muted small">Пригодится, если у вас несколько ключей одного провайдера.</span>
        </label>
        {!own && <label className="field">Адрес API
          <input value={url} onChange={(e) => setUrl(e.target.value)} className="mono" spellCheck={false} />
          <span className="muted small">Менять не нужно, если только провайдер сам не попросил.</span>
          {fieldErr('url')}
        </label>}
        <label className="check small">
          <input type="checkbox" checked={useNow} onChange={(e) => setUseNow(e.target.checked)} />
          Сразу анализировать резюме через этого провайдера
        </label>
        {tpl.note && <div className="notice n-info small">{tpl.note}</div>}
      </div>}

      {err && !shownAt(err.field) && <p className="error-box" role="alert">{err.message}</p>}
      <div className="row connect-actions">
        <span className="grow" />
        <button className="btn primary" disabled={busy}>{busy ? 'Проверяю ключ…' : 'Подключить'}</button>
      </div>
    </form>
  )
}

/** Список моделей провайдера с возможностью вписать название вручную. */
export function ModelSelect({ value, models, onChange, label, disabled }: {
  value: string; models: string[]; onChange: (v: string) => void; label: string; disabled?: boolean
}) {
  const known = models.includes(value)
  const [manual, setManual] = useState(!known && !!value && models.length > 0)
  if (!models.length || manual) {
    return (
      <div className="row" style={{ gap: 8 }}>
        <input className="grow mono" aria-label={label} value={value} disabled={disabled} placeholder="название модели"
          onChange={(e) => onChange(e.target.value)} />
        {models.length > 0 && <button type="button" className="btn-link small" onClick={() => { setManual(false); if (!known) onChange(models[0]) }}>Выбрать из списка</button>}
      </div>
    )
  }
  return (
    <select aria-label={label} value={known ? value : ''} disabled={disabled} className="mono"
      onChange={(e) => { if (e.target.value === '__manual') setManual(true); else onChange(e.target.value) }}>
      {!known && <option value="" disabled>выберите модель</option>}
      {models.map((m) => <option key={m} value={m}>{m}</option>)}
      <option value="__manual">Другая — вписать название…</option>
    </select>
  )
}

function Connected({ result, onDone }: { result: AIQuickConnectOut; onDone: () => void }) {
  const picked = result.models
  const models = result.available ?? []
  const [fast, setFast] = useState(picked?.fast ?? '')
  const [strong, setStrong] = useState(picked?.strong ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changed = !!picked && (fast.trim() !== picked.fast || strong.trim() !== picked.strong)
  const canPick = !!result.used && !!result.provider && models.length > 0

  // Другие модели: сначала пробный запрос к умной модели, потом сохранить выбор.
  const finish = async () => {
    if (!changed || !result.provider) { onDone(); return }
    setBusy(true); setError('')
    try {
      const id = result.provider.id
      for (const m of new Set([fast.trim(), strong.trim()])) {
        const t = await api.testAiProvider(id, m)
        if (!t.ok) { setError(`Модель ${m} не ответила: ${t.message}`); return }
      }
      const s = await api.aiSettings()
      await api.saveAiSettings({
        preset: s.preset, prices: s.prices, monthly_budget: s.monthly_budget, user_daily_limit: s.user_daily_limit,
        warn_percent: s.warn_percent, pd_policy: s.pd_policy,
        roles: { ...s.roles, fast: { provider_id: id, model: fast.trim() }, strong: { provider_id: id, model: strong.trim() } },
      })
      onDone()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="stack-s connect">
      <div className="ok-box" role="status"><Icon name="check" /> {result.message}</div>
      {canPick ? <>
        <p className="muted small" style={{ margin: 0 }}>Модели программа выбрала сама. Можно взять любую другую из {models.length} моделей провайдера.</p>
        <label className="field">Быстрая модель — выделяет требования из текста вакансии
          <ModelSelect label="Быстрая модель" value={fast} models={models} onChange={setFast} disabled={busy} />
        </label>
        <label className="field">Умная модель — пишет отчёт по кандидату
          <ModelSelect label="Умная модель" value={strong} models={models} onChange={setStrong} disabled={busy} />
        </label>
      </> : picked && result.used && <dl className="review">
        <dt>Требования из текста вакансии</dt><dd className="mono small">{picked.fast}</dd>
        <dt>Отчёт по кандидату</dt><dd className="mono small">{picked.strong}</dd>
      </dl>}
      {!canPick && <p className="muted small" style={{ margin: 0 }}>Поменять модели можно в «Настройки → ИИ → Провайдеры и модели».</p>}
      {error && <p className="error-box" role="alert">{error}</p>}
      <div className="row connect-actions"><span className="grow" />
        <button type="button" className="btn primary" onClick={finish} disabled={busy} data-autofocus="">
          {busy ? 'Проверяю модель…' : changed ? 'Сохранить выбор' : 'Готово'}</button></div>
    </div>
  )
}

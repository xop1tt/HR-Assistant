import { inBackground } from '../inBackground'
import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../api'
import { desktopCommand, isDesktop } from '../desktop'
import type { AICatalog, AIQuickConnectOut, AITemplate } from '../types'
import { Icon } from './Icon'
import { ScopePick } from './ScopePick'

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

export function ConnectFlow({ catalog, onConnected, onCancel, cancelLabel = tr('Отмена'), showResult = true }: {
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
  const list = catalog.templates.toSorted((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
  return (
    <div className="stack-s connect">
      <p className="muted" style={{ margin: 0 }}>{tr('Не знаете, что выбрать? Начните с GigaChat или YandexGPT: оба работают в России.')}<Info about={tr('Провайдер и ключ')} text={HELP.provider} /></p>
      <div className="tpl-grid">
        {list.map((t, i) => (
          <button key={t.id} type="button" className="tpl" onClick={() => onPick(t)} data-autofocus={i === 0 ? '' : undefined}>
            <span className="b">{t.title}</span>
            {t.vendor && <span className="muted small">{t.vendor}</span>}
            {t.blurb && <span className="small">{t.blurb}</span>}
            {t.private && !catalog.private_hosts && <span className="badge bd-mid">{tr('нужна настройка сервера')}</span>}
          </button>
        ))}
      </div>
      {onCancel && <div className="row connect-actions"><span className="grow" /><button type="button" className="btn" onClick={onCancel}>{cancelLabel}</button></div>}
    </div>
  )
}

/**
 * Ключ со страницы провайдера: из окна ключа программы, из буфера обмена при возвращении или кнопкой «Вставить».
 * onFilled — ключ или код каталога подставлен: прежняя ошибка больше не относится к делу.
 */
function useKeyCapture(tpl: AITemplate, desktop: boolean, onFilled: () => void) {
  const [key, setKey] = useState('')
  const [folder, setFolder] = useState('')
  const [hint, setHint] = useState('')
  const filledRef = useRef(onFilled)
  filledRef.current = onFilled
  const opened = useRef(false)
  const keyRef = useRef('')
  keyRef.current = key
  const folderRef = useRef('')
  folderRef.current = folder

  // Окно ключа в программе: скопированное там приходит сюда. Ключ — в поле ключа, код каталога
  // Яндекса — в своё поле; когда всё нужное есть, окно ключа закрывается.
  useEffect(() => {
    if (!desktop) return undefined
    window.__hraDesktopKey = (text: string) => {
      const pasted = String(text || '').trim()
      let got = false
      if (keyLooksRight(tpl, pasted)) { keyRef.current = pasted; setKey(pasted); got = true }
      else if (tpl.options.folder_id && FOLDER.test(pasted)) { folderRef.current = pasted; setFolder(pasted); got = true }
      if (!got) return
      filledRef.current()
      const ready = Boolean(keyRef.current) && (!tpl.options.folder_id || Boolean(folderRef.current))
      setHint(ready ? tr('Всё получено со страницы провайдера. Осталось нажать «Подключить».')
        : tpl.options.folder_id && !folderRef.current ? tr('Ключ получен. Теперь скопируйте там код каталога (начинается с b1g) или впишите его ниже.')
          : tr('Код каталога получен. Теперь скопируйте ключ.'))
      if (ready) inBackground(desktopCommand('browse-close'))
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
    if (!tpl.key_pattern) return undefined
    const grab = async () => {
      if (keyRef.current || document.visibilityState !== 'visible') return
      const text = await readClipboard(opened.current)
      if (text && !keyRef.current && keyLooksRight(tpl, text)) {
        setKey(text); filledRef.current()
        setHint(tr('Ключ подставлен из буфера обмена. Осталось нажать «Подключить».'))
      }
    }
    inBackground(grab())
    window.addEventListener('focus', grab)
    document.addEventListener('visibilitychange', grab)
    return () => { window.removeEventListener('focus', grab); document.removeEventListener('visibilitychange', grab) }
  }, [tpl])

  const paste = async () => {
    const text = await readClipboard(true)
    if (text === null) { setHint(tr('Программе не дали доступ к буферу обмена. Нажмите в поле ключа и вставьте его сочетанием Ctrl+V.')); return }
    if (!text) { setHint(tr('В буфере обмена пусто. Скопируйте ключ на странице провайдера.')); return }
    setKey(text); filledRef.current()
    setHint(tpl.key_pattern && !keyLooksRight(tpl, text) ? tr('Вставлено. Это не похоже на ключ этого провайдера: проверьте, что скопировали именно ключ.') : tr('Ключ вставлен.'))
  }
  const typeKey = (text: string) => { setKey(text); setHint('') }
  /** Ушли за ключом в обычный браузер: по возвращении можно спросить доступ к буферу обмена. */
  const leave = () => { opened.current = true }
  return { key, folder, hint, typeKey, setFolder, paste, leave, openKeyPage }
}

function KeyStep({ catalog, tpl, onBack, onConnected }: {
  catalog: AICatalog; tpl: AITemplate; onBack: () => void; onConnected: (r: AIQuickConnectOut) => void
}) {
  const [scope, setScope] = useState(tpl.options.scope?.default ?? '')
  const own = Boolean(tpl.private) || tpl.id === 'custom'
  const [url, setUrl] = useState(tpl.base_url)
  const [name, setName] = useState('')
  const [useNow, setUseNow] = useState(true)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<{ field: Field; message: string } | null>(null)
  const needsKey = tpl.needs_key !== false
  const desktop = isDesktop()
  const { key, folder, hint, typeKey, setFolder, paste, leave, openKeyPage } = useKeyCapture(tpl, desktop, () => setErr(null))
  const connect = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setErr(null)
    try {
      const options: Record<string, string> = {}
      if (tpl.options.scope) options.scope = scope
      if (tpl.options.folder_id) options.folder_id = folder.trim()
      const result = await api.aiQuickConnect({ template: tpl.id, api_key: key.trim(), options,
        base_url: url.trim() !== tpl.base_url ? url.trim() : '', name: name.trim(), use_now: useNow })
      if (result.ok) onConnected(result)
      else setErr({ field: result.field || '', message: result.message })
    } catch (e2) { setErr({ field: '', message: (e2 as Error).message }) } finally { setBusy(false) }
  }

  const fieldErr = (f: Field) => err?.field === f ? <span className="tag-bad-fg small" role="alert">{err.message}</span> : null
  // Ошибка показывается у своего поля, если оно на экране; иначе — общей плашкой над кнопкой.
  const shownAt = (f: Field) => f === 'key' || (f === 'url' && (own || more)) || (f === 'scope' && Boolean(tpl.options.scope))
    || (f === 'folder_id' && Boolean(tpl.options.folder_id))
  const step = tpl.key_url ? 2 : 1
  return (
    <form className="stack-s connect" onSubmit={connect}>
      <div className="row connect-head">
        <div className="grow"><div className="b">{tpl.title}</div>{tpl.vendor && <div className="muted small">{tpl.vendor}</div>}</div>
        <button type="button" className="btn-link" onClick={onBack}>{tr('Выбрать другого')}</button>
      </div>

      {tpl.key_url && <KeyPageStep tpl={tpl} url={tpl.key_url} desktop={desktop} onOpen={openKeyPage} onBrowser={leave} />}

      <section className="connect-step">
        <h3><span className="num">{step}</span>{needsKey ? tr('Вставьте ключ') : own ? tr('Укажите, где работает нейросеть') : tr('Подключите')}</h3>
        {own && <OwnAddress tpl={tpl} value={url} onChange={setUrl} error={fieldErr('url')} />}
        <KeyField tpl={tpl} value={key} hint={hint} required={needsKey} onType={typeKey} onPaste={paste} error={fieldErr('key')} />
        {tpl.options.scope && <ScopePick scope={tpl.options.scope} value={scope} onChange={setScope}>
          <span className="muted small">{tr('Это написано в личном кабинете GigaChat. Если не уверены, оставьте «Я сам».')}</span>
          {fieldErr('scope')}
        </ScopePick>}
        {tpl.options.folder_id && <label className="field">{tpl.options.folder_id.label}
          <input required value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={tpl.options.folder_id.placeholder} spellCheck={false} />
          {tpl.options.folder_id.help && <span className="muted small">{tpl.options.folder_id.help}</span>}
          {fieldErr('folder_id')}
        </label>}
        {tpl.private && !catalog.private_hosts && <div className="notice n-warn small">{tr('Сервер программы пока не разрешает адреса внутри сети компании. Попросите администратора включить HRA_AI_ALLOW_PRIVATE_HOSTS.')}</div>}
      </section>

      <button type="button" className="btn-link" aria-expanded={more} onClick={() => setMore(!more)}>{more ? tr('Скрыть настройки для опытных') : tr('Для опытных')}</button>
      {more && <div className="stack-s connect-more">
        <label className="field">{tr('Название в списке')}
          <input maxLength={64} value={name} onChange={(e) => setName(e.target.value)} placeholder={tpl.title} />
          <span className="muted small">{tr('Пригодится, если у вас несколько ключей одного провайдера.')}</span>
        </label>
        {!own && <label className="field">{tr('Адрес API')}
          <input value={url} onChange={(e) => setUrl(e.target.value)} className="mono" spellCheck={false} />
          <span className="muted small">{tr('Менять не нужно, если только провайдер сам не попросил.')}</span>
          {fieldErr('url')}
        </label>}
        <label className="check small">
          <input type="checkbox" checked={useNow} onChange={(e) => setUseNow(e.target.checked)} />
          {tr('Сразу анализировать резюме через этого провайдера')}
        </label>
        {tpl.note && <div className="notice n-info small">{tpl.note}</div>}
      </div>}

      {err && !shownAt(err.field) && <p className="error-box" role="alert">{err.message}</p>}
      <div className="row connect-actions">
        <span className="grow" />
        <button type="submit" className="btn primary" disabled={busy}>{busy ? tr('Проверяю ключ…') : tr('Подключить')}</button>
      </div>
    </form>
  )
}

function KeyPageStep({ tpl, url, desktop, onOpen, onBrowser }: {
  tpl: AITemplate; url: string; desktop: boolean; onOpen: (e: React.MouseEvent) => void; onBrowser: () => void
}) {
  return (
    <section className="connect-step">
      <h3><span className="num">1</span>{tr`Получите ключ на сайте ${tpl.title}`}</h3>
      {tpl.key_steps && <ol className="connect-howto">{tpl.key_steps.map((s) => <li key={s}>{s}</li>)}</ol>}
      <a className="btn primary" href={url} target="_blank" rel="noopener noreferrer"
        onClick={onOpen}><Icon name="external" />{tr('Открыть страницу ключа')}</a>
      <span className="muted small">{desktop
        ? tr('Страница откроется окном программы. Нажмите там «Копировать» у ключа — он сразу появится здесь.')
        : tr('Страница откроется в браузере. Когда скопируете ключ и вернётесь сюда, он подставится сам.')}</span>
      {desktop && <a className="btn-link small" href={url} target="_blank" rel="noopener noreferrer"
        onClick={onBrowser}>{tr('Открыть в обычном браузере')}</a>}
    </section>
  )
}

function OwnAddress({ tpl, value, onChange, error }: { tpl: AITemplate; value: string; onChange: (v: string) => void; error: ReactNode }) {
  return (
    <label className="field">{tr('Адрес сервера')}
      <input required value={value} onChange={(e) => onChange(e.target.value)} className="mono" spellCheck={false}
        placeholder={tpl.sample_url ?? 'https://…/v1'} />
      <span className="muted small">{tpl.id === 'custom' ? tr('Адрес API из документации сервиса, обычно заканчивается на /v1.') : tr('Его подскажет администратор. Если нейросеть на этом компьютере — localhost.')}</span>
      {error}
    </label>
  )
}

function KeyField({ tpl, value, hint, required, onType, onPaste, error }: {
  tpl: AITemplate; value: string; hint: string; required: boolean; onType: (v: string) => void; onPaste: () => void; error: ReactNode
}) {
  const input = (
    <div className="row" style={{ gap: 8 }}>
      <input className="grow mono" type="password" autoComplete="off" spellCheck={false} value={value} required={required}
        onChange={(e) => onType(e.target.value)} data-autofocus={tpl.key_url ? undefined : ''} />
      <button type="button" className="btn" onClick={onPaste}>{tr('Вставить')}</button>
    </div>
  )
  return (
    <label className="field">{tpl.key_label || tr('Ключ')}{!required && <span className="muted small"> {tr('(если есть)')}</span>}
      {input}
      {tpl.key_help && <span className="muted small">{tpl.key_help}</span>}
      {hint && <span className="small tag-good-fg" role="status">{hint}</span>}
      {error}
    </label>
  )
}

/** Список моделей провайдера с возможностью вписать название вручную. */
export function ModelSelect({ value, models, onChange, label, disabled }: {
  value: string; models: string[]; onChange: (v: string) => void; label: string; disabled?: boolean
}) {
  const known = models.includes(value)
  const [manual, setManual] = useState(!known && Boolean(value) && models.length > 0)
  if (!models.length || manual) {
    return (
      <div className="row" style={{ gap: 8 }}>
        <input className="grow mono" aria-label={label} value={value} disabled={disabled} placeholder={tr('название модели')}
          onChange={(e) => onChange(e.target.value)} />
        {models.length > 0 && <button type="button" className="btn-link small" onClick={() => { setManual(false); if (!known) onChange(models[0] ?? '') }}>{tr('Выбрать из списка')}</button>}
      </div>
    )
  }
  return (
    <select aria-label={label} value={known ? value : ''} disabled={disabled} className="mono"
      onChange={(e) => { if (e.target.value === '__manual') setManual(true); else onChange(e.target.value) }}>
      {!known && <option value="" disabled>{tr('выберите модель')}</option>}
      {models.map((m) => <option key={m} value={m}>{m}</option>)}
      <option value="__manual">{tr('Другая — вписать название…')}</option>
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
  const changed = picked !== undefined && (fast.trim() !== picked.fast || strong.trim() !== picked.strong)
  const canPick = Boolean(result.used) && Boolean(result.provider) && models.length > 0

  // Другие модели: сначала пробный запрос к умной модели, потом сохранить выбор.
  const finish = async () => {
    if (!changed || !result.provider) { onDone(); return }
    setBusy(true); setError('')
    try {
      const id = result.provider.id
      for (const m of new Set([fast.trim(), strong.trim()])) {
        // oxlint-disable-next-line no-await-in-loop -- модели проверяем по очереди: после первой ошибки остальные не нужны
        const test = await api.testAiProvider(id, m)
        if (!test.ok) { setError(tr`Модель ${m} не ответила: ${test.message}`); return }
      }
      const current = await api.aiSettings()
      await api.saveAiSettings({
        preset: current.preset, prices: current.prices, monthly_budget: current.monthly_budget, user_daily_limit: current.user_daily_limit,
        warn_percent: current.warn_percent, pd_policy: current.pd_policy,
        roles: { ...current.roles, fast: { provider_id: id, model: fast.trim() }, strong: { provider_id: id, model: strong.trim() } },
      })
      onDone()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="stack-s connect">
      <div className="ok-box" role="status"><Icon name="check" /> {result.message}</div>
      {canPick ? <>
        <p className="muted small" style={{ margin: 0 }}>{tr`Модели программа выбрала сама. Можно взять любую другую из ${models.length} моделей провайдера.`}</p>
        <label className="field">{tr('Быстрая модель — выделяет требования из текста вакансии')}
          <ModelSelect label={tr('Быстрая модель')} value={fast} models={models} onChange={setFast} disabled={busy} />
        </label>
        <label className="field">{tr('Умная модель — пишет отчёт по кандидату')}
          <ModelSelect label={tr('Умная модель')} value={strong} models={models} onChange={setStrong} disabled={busy} />
        </label>
      </> : picked && result.used && <dl className="review">
        <dt>{tr('Требования из текста вакансии')}</dt><dd className="mono small">{picked.fast}</dd>
        <dt>{tr('Отчёт по кандидату')}</dt><dd className="mono small">{picked.strong}</dd>
      </dl>}
      {!canPick && <p className="muted small" style={{ margin: 0 }}>{tr('Поменять модели можно в «Настройки → ИИ → Провайдеры и модели».')}</p>}
      {error && <p className="error-box" role="alert">{error}</p>}
      <div className="row connect-actions"><span className="grow" />
        <button type="button" className="btn primary" onClick={finish} disabled={busy} data-autofocus="">
          {busy ? tr('Проверяю модель…') : changed ? tr('Сохранить выбор') : tr('Готово')}</button></div>
    </div>
  )
}

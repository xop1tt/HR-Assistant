import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { keyed } from '../keys'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { plural } from '../ui'
import type { Candidate, ContactsMode, ResumeSource, ResumeSourceIn, SourceBrief, SourceCatalog, SourceCatalogItem, SourceContact,
  SourceExperience, SourceKind, SourceOrder, SourceSearchIn, SourceSearchPage, Vacancy } from '../types'
import type { Route } from '../router'
import { Icon } from './Icon'
import { Sheet, SheetMode, useConfirm, useToast } from './Overlay'

// Площадки с резюме: учётные записи работодателя на hh.ru и SuperJob, поиск кандидатов под вакансию,
// импорт выбранных резюме в вакансию и открытие контактов по подтверждению.

const STATUS: Record<ResumeSource['status'], { label: string; cls: string }> = {
  ok: { label: tr('подключена'), cls: 'bd-good' }, error: { label: tr('нужно внимание'), cls: 'bd-bad' }, disconnected: { label: tr('не подключена'), cls: 'bd-unk' },
}
const CONTACTS: Record<ContactsMode, string> = {
  all: tr('все сотрудники'), admin: tr('только администраторы'), off: tr('никто'),
}
const SOURCE_LABEL: Record<string, string> = { hh: 'hh.ru', superjob: 'SuperJob' }
const RETURN_KEY = 'hra.sources.return'

export const defaultRedirect = () => `${window.location.origin}/`

function draftFor(item: SourceCatalogItem, taken: string[]): ResumeSourceIn {
  let name = item.title
  for (let i = 2; taken.includes(name); i++) name = `${item.title} ${i}`
  return {
    kind: item.kind, name, enabled: true, client_id: '', client_secret: '', redirect_uri: defaultRedirect(),
    options: { contact_email: '', default_area: '', contacts: 'all' },
  }
}

// ---------- Настройки: «Площадки с резюме» ----------
export function SourcesSettings({ onClose }: { onClose: () => void }) {
  const ask = useConfirm()
  const toast = useToast()
  const [catalog, setCatalog] = useState<SourceCatalog | null>(null)
  const [rows, setRows] = useState<ResumeSource[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [dialog, setDialog] = useState<{ id: string | null; draft: ResumeSourceIn; item: SourceCatalogItem } | 'pick' | null>(null)
  const [paste, setPaste] = useState(false)

  const load = async () => {
    try {
      const [cat, list] = await Promise.all([api.sourceCatalog(), api.sources()])
      setCatalog(cat); setRows(list); setError('')
    } catch (e) { setError((e as Error).message) }
  }
  useEffect(() => { inBackground(load()) }, [])

  const itemOf = (kind: SourceKind) => catalog?.available.find((x) => x.kind === kind)
  const replace = (s: ResumeSource) => setRows((r) => r?.map((x) => x.id === s.id ? s : x) ?? null)
  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id)
    try { await fn() } catch (e) { toast((e as Error).message, 'error') } finally { setBusy('') }
  }

  const connect = (s: ResumeSource) => run(s.id, async () => {
    const { url } = await api.connectSource(s.id)
    // После входа площадка вернёт браузер на адрес возврата; запоминаем, куда вести дальше.
    sessionStorage.setItem(RETURN_KEY, window.location.hash || '#/settings/sources')
    window.location.assign(url)
  })
  const check = (s: ResumeSource) => run(s.id, async () => {
    const checked = await api.checkSource(s.id)
    replace(checked)
    toast(checked.status === 'ok' ? tr('Вход действует, доступ проверен') : checked.status_error || tr('Площадка не ответила'), checked.status === 'ok' ? 'ok' : 'error')
  })
  const disconnect = async (s: ResumeSource) => {
    if (!await ask({ title: tr`Отключить «${s.name}»?`, ok: tr('Отключить'),
      text: tr('Программа забудет вход на площадке. Импортированные кандидаты останутся. Чтобы искать снова, войдите на площадке ещё раз.') })) return
    inBackground(run(s.id, async () => replace(await api.disconnectSource(s.id))))
  }
  const remove = async (s: ResumeSource) => {
    if (!await ask({ title: tr`Удалить учётную запись «${s.name}»?`, ok: tr('Удалить'), danger: true,
      text: tr('Ключи приложения и вход будут удалены. Импортированные кандидаты останутся в вакансиях, но открыть их контакты через эту запись будет нельзя.') })) return
    inBackground(run(s.id, async () => { await api.deleteSource(s.id); setRows((r) => r?.filter((x) => x.id !== s.id) ?? null) }))
  }
  const edit = (s: ResumeSource) => {
    const item = itemOf(s.kind)
    if (item) setDialog({ id: s.id, item, draft: { kind: s.kind, name: s.name, enabled: s.enabled, client_id: s.client_id, client_secret: '',
      redirect_uri: s.redirect_uri, options: { ...s.options } } })
  }
  const add = () => {
    if (!catalog) return
    const [item, ...more] = catalog.available
    if (item && !more.length) {
      setDialog({ id: null, item, draft: draftFor(item, rows?.map((x) => x.name) ?? []) })
    } else setDialog('pick')
  }

  const actions = (
    <div className="row">
      {Boolean(rows?.length) && <button className="btn" onClick={() => setPaste(true)}>{tr('Завершить вход вручную')}</button>}
      <button className="btn primary" disabled={!catalog || !catalog.keys_storable} onClick={add}>{tr('Добавить площадку')}</button>
    </div>
  )
  return (
    <Sheet title={tr('Площадки с резюме')} onClose={onClose}>
      <section data-set="sources" className="stack-s">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2>{tr('Учётные записи работодателя')}<Info about={tr('Поиск резюме на площадках')} text={HELP.sources} /></h2>
          {actions}
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {tr('Нужны платный доступ к базе резюме и своё приложение на площадке.')}
        </p>
        {catalog && !catalog.keys_storable && <div className="notice n-warn">{tr('На сервере не задан HRA_SECRET_KEY, поэтому ключи площадок сохранить нельзя. Его задаёт тот, кто разворачивал сервер (см. «Установка на сервер» в wiki проекта).')}</div>}
        {error && <p className="error-box" role="alert">{error}</p>}
        {rows === null && !error && <p className="muted">{tr('Загрузка…')}</p>}
        {rows?.length === 0 && <div className="empty small">{tr('Площадки пока не подключены.')}</div>}
        {rows && rows.length > 0 && <table className="users ai-accounts">
          <thead><tr><th>{tr('Учётная запись')}</th><th>{tr('Работодатель')}</th><th>{tr('Доступ')}</th><th>{tr('Состояние')}</th><th /></tr></thead>
          <tbody>{rows.map((s) => (
            <tr key={s.id}>
              <td><div className="b">{s.name}</div><div className="muted small">{s.title}{!s.enabled && tr(' · выключена')}</div>
                <div className="muted small">{tr`контакты открывают: ${CONTACTS[s.options.contacts] ?? s.options.contacts}`}</div></td>
              <td className="small">{s.account.employer
                ? <><div>{s.account.employer}</div>{s.account.manager && <div className="muted">{s.account.manager}</div>}</>
                : <span className="muted">—</span>}</td>
              <td className="small">{s.account.access?.limit ?? <span className="muted">—</span>}</td>
              <td className="small">
                <span className={`badge ${STATUS[s.status].cls}`}>{STATUS[s.status].label}</span>
                {s.status_error && <div className="muted small">{s.status_error}</div>}
              </td>
              <td className="act"><div className="acts">
                <button className="btn-link" disabled={busy === s.id} onClick={() => connect(s)}>{s.connected ? tr('Войти заново') : tr('Войти на площадке')}</button>
                {s.connected && <button className="btn-link" disabled={busy === s.id} onClick={() => check(s)}>{tr('Проверить')}</button>}
                {s.connected && <button className="btn-link" disabled={busy === s.id} onClick={() => disconnect(s)}>{tr('Отключить')}</button>}
                <button className="btn-link" onClick={() => edit(s)}>{tr('Изменить')}</button>
                <button className="btn-link tag-bad-fg" disabled={busy === s.id} onClick={() => remove(s)}>{tr('Удалить')}</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table>}
      </section>
      {catalog && <section data-set="source-apps" className="stack-s">
        <h2>{tr('Какие площадки можно подключить')}<Info about={tr('Регистрация приложения')} text={HELP.sourceApps} /></h2>
        <ul className="src-cat small">
          {catalog.available.map((x) => (
            <li key={x.kind}><span className="b">{x.title}</span> — {x.needs}{' '}
              <a href={x.register_url} target="_blank" rel="noreferrer noopener">{tr('Регистрация приложения')}</a>{' · '}
              <a href={x.docs_url} target="_blank" rel="noreferrer noopener">{tr('Документация API')}</a></li>
          ))}
          {catalog.unavailable.map((x) => (
            <li key={x.title} className="muted"><span className="b">{x.title}</span> {tr`— подключить нельзя: ${x.reason}.`}</li>
          ))}
        </ul>
        <p className="muted small" style={{ margin: 0 }}>
          {tr('Адрес возврата для регистрации приложения:')} <span className="mono">{defaultRedirect()}</span>
        </p>
      </section>}
      {dialog && catalog && <SheetMode.Provider value="modal">
        {dialog === 'pick'
          ? <Sheet title={tr('Какую площадку подключить?')} onClose={() => setDialog(null)}>
            <div className="tpl-grid">
              {catalog.available.map((t, i) => (
                <button key={t.kind} className="tpl" data-autofocus={i === 0 ? '' : undefined}
                  onClick={() => setDialog({ id: null, item: t, draft: draftFor(t, rows?.map((x) => x.name) ?? []) })}>
                  <span className="b">{t.title}</span><span className="muted small">{t.needs}</span>
                </button>
              ))}
            </div>
          </Sheet>
          : <SourceDialog {...dialog} hasSecret={Boolean(rows?.find((x) => x.id === dialog.id)?.has_secret)}
              onClose={() => setDialog(null)} onSaved={() => { setDialog(null); inBackground(load()) }} />}
      </SheetMode.Provider>}
      {paste && <SheetMode.Provider value="modal">
        <PasteDialog onClose={() => setPaste(false)} onDone={(s) => { setPaste(false); inBackground(load()); toast(tr`«${s.name}» подключена`, 'ok') }} />
      </SheetMode.Provider>}
    </Sheet>
  )
}

function SourceDialog({ id, item, draft: initial, hasSecret, onClose, onSaved }: {
  id: string | null; item: SourceCatalogItem; draft: ResumeSourceIn; hasSecret: boolean; onClose: () => void; onSaved: () => void
}) {
  const [d, setD] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (patch: Partial<ResumeSourceIn>) => setD({ ...d, ...patch })
  const opt = (patch: Partial<ResumeSourceIn['options']>) => setD({ ...d, options: { ...d.options, ...patch } })
  const hh = item.kind === 'hh'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      const body = { ...d, name: d.name.trim(), client_id: d.client_id.trim(), redirect_uri: d.redirect_uri.trim() }
      if (id) await api.updateSource(id, body)
      else await api.addSource(body)
      onSaved()
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }

  return (
    <Sheet title={id ? tr`Учётная запись «${initial.name}»` : tr`Новая площадка: ${item.title}`} onClose={onClose} foot={<>
      <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
      <button type="submit" className="btn primary" form="src-account" disabled={busy}>{busy ? tr('Сохраняю…') : id ? tr('Сохранить') : tr('Добавить')}</button>
    </>}>
      <form id="src-account" className="stack-s" onSubmit={submit}>
        <div className="notice n-info small">{tr`${item.needs} Данные приложения — Client ID и Client Secret — выдаются в кабинете разработчика площадки.`}</div>
        <label className="field">{tr('Название')}
          <input required maxLength={64} value={d.name} onChange={(e) => set({ name: e.target.value })} data-autofocus="" />
          <span className="muted small">{tr('Так площадку увидят рекрутеры при поиске, например «hh.ru — отдел продаж».')}</span>
        </label>
        <label className="field">Client ID
          <input required maxLength={255} value={d.client_id} className="mono" autoComplete="off" onChange={(e) => set({ client_id: e.target.value })} />
        </label>
        <label className="field">{hh ? 'Client Secret' : 'Secret key'}
          <input type="password" maxLength={1024} autoComplete="off" required={!id || !hasSecret} value={d.client_secret}
            placeholder={id && hasSecret ? tr('пусто — оставить прежний') : ''} onChange={(e) => set({ client_secret: e.target.value })} />
          <span className="muted small">{tr('Хранится зашифрованным и после сохранения не показывается.')}</span>
        </label>
        <label className="field">{tr('Адрес возврата (Redirect URI)')}
          <input required maxLength={512} value={d.redirect_uri} className="mono" onChange={(e) => set({ redirect_uri: e.target.value })} />
          <span className="muted small">{tr('Должен совпадать с адресом, указанным в настройках приложения на площадке. Обычно это адрес программы.')}</span>
        </label>
        {hh && <label className="field">{tr('Почта для связи')}
          <input type="email" required maxLength={255} value={d.options.contact_email} onChange={(e) => opt({ contact_email: e.target.value })} />
          <span className="muted small">{tr('hh.ru требует указывать её в каждом запросе приложения, чтобы связаться при проблемах.')}</span>
        </label>}
        <label className="field">{tr('Регион поиска по умолчанию')}
          <input maxLength={64} value={d.options.default_area} onChange={(e) => opt({ default_area: e.target.value })}
            placeholder={hh ? tr('например, 1 — Москва, 2 — Санкт-Петербург, 113 — вся Россия') : tr('например, 4 — Москва или название города')} />
          <span className="muted small">{tr`${hh ? tr('Номер региона hh.ru.') : tr('Номер или название города SuperJob.')} Пусто — без ограничения. Рекрутер может поменять при поиске.`}</span>
        </label>
        <fieldset className="field">
          <legend>{tr('Кто может открывать контакты кандидатов')}</legend>
          <div className="seg-pick" role="radiogroup" aria-label={tr('Кто может открывать контакты')}>
            {(Object.keys(CONTACTS) as ContactsMode[]).map((m) => (
              <button type="button" key={m} role="radio" aria-checked={d.options.contacts === m}
                className={d.options.contacts === m ? 'on' : ''} onClick={() => opt({ contacts: m })}>
                <span className="b">{CONTACTS[m]}</span>
              </button>
            ))}
          </div>
          <span className="muted small" style={{ fontWeight: 400 }}>{tr('Открытие контактов может расходовать платный лимит компании на площадке.')}</span>
        </fieldset>
        <label className="small check row">
          <input type="checkbox" checked={d.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          {tr('Показывать площадку рекрутерам при поиске')}
        </label>
        {id && <p className="muted small" style={{ margin: 0 }}>{tr('Если сменить Client ID или ключ, программа забудет текущий вход: войдите на площадке заново.')}</p>}
        {error && <p className="error-box" role="alert">{error}</p>}
      </form>
    </Sheet>
  )
}

function PasteDialog({ onClose, onDone }: { onClose: () => void; onDone: (s: ResumeSource) => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try { onDone(await api.completeSourceLogin({ redirect_url: url.trim() })) } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <Sheet title={tr('Завершить вход на площадке')} onClose={onClose} foot={<>
      <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
      <button type="submit" className="btn primary" form="src-paste" disabled={busy || !url.trim()}>{busy ? tr('Проверяю…') : tr('Завершить вход')}</button>
    </>}>
      <form id="src-paste" className="stack-s" onSubmit={submit}>
        <p className="muted small" style={{ margin: 0 }}>{tr('После входа площадка открывает адрес возврата с кодом в конце:')} <span className="mono">…?code=…&amp;state=…</span>{tr('. Скопируйте этот адрес целиком из строки браузера. Код действует несколько минут и только для вас.')}</p>
        <label className="field">{tr('Адрес из строки браузера')}
          <textarea required rows={3} className="mono" value={url} onChange={(e) => setUrl(e.target.value)} data-autofocus="" />
        </label>
        {error && <p className="error-box" role="alert">{error}</p>}
      </form>
    </Sheet>
  )
}

// ---------- Возврат с площадки после входа ----------
// Площадка возвращает браузер на адрес программы с ?code=…&state=hra1…; здесь вход завершается
// и адрес очищается, чтобы код не остался в истории и закладках.
export function useSourceLoginReturn(go: (r: Route, replace?: boolean) => void) {
  const toast = useToast()
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    const query = new URLSearchParams(window.location.search)
    const state = query.get('state') ?? ''
    if (!state.startsWith('hra1.')) return
    done.current = true
    const code = query.get('code') ?? ''
    const err = query.get('error')
    const back = sessionStorage.getItem(RETURN_KEY)
    sessionStorage.removeItem(RETURN_KEY)
    window.history.replaceState(null, '', `${window.location.pathname}${back?.startsWith('#/') ? back : '#/settings/sources'}`)
    go({ page: 'settings', section: 'sources' }, true)
    if (err || !code) {
      toast(err === 'access_denied' ? tr('Вход на площадке отменён') : tr('Площадка не дала доступ: вход не завершён'), 'error')
      return
    }
    api.completeSourceLogin({ code, state })
      .then((s) => toast(s.status === 'ok' ? tr`«${s.name}» подключена` : `«${s.name}»: ${s.status_error || tr('вход не подтверждён')}`, s.status === 'ok' ? 'ok' : 'error'))
      .catch((e) => toast((e as Error).message, 'error'))
  }, [go, toast])
}

// ---------- Поиск на площадках со страницы вакансии ----------
const EXPERIENCE: { value: SourceExperience; label: string }[] = [
  { value: '', label: tr('любой опыт') }, { value: 'noExperience', label: tr('без опыта') }, { value: 'between1And3', label: tr('от 1 до 3 лет') },
  { value: 'between3And6', label: tr('от 3 до 6 лет') }, { value: 'moreThan6', label: tr('больше 6 лет') },
]
const ORDER: { value: SourceOrder; label: string }[] = [
  { value: 'relevance', label: tr('по соответствию') }, { value: 'publication_time', label: tr('сначала обновлённые') },
  { value: 'salary_desc', label: tr('по убыванию зарплаты') }, { value: 'salary_asc', label: tr('по возрастанию зарплаты') },
]
const PERIODS = [{ value: 0, label: tr('за всё время') }, { value: 1, label: tr('за сутки') }, { value: 3, label: tr('за 3 дня') },
  { value: 7, label: tr('за неделю') }, { value: 30, label: tr('за месяц') }, { value: 365, label: tr('за год') }]
const MAX_PICK = 20

const years = (m: number | null) => {
  if (m === null || m === undefined) return ''
  const whole = Math.floor(m / 12), rest = m % 12
  return [whole && `${whole} ${plural(whole, 'год', 'года', 'лет')}`, rest && tr`${rest} мес.`].filter(Boolean).join(' ') || tr('меньше месяца')
}

export function SourceSearch({ vacancy, onClose, onImported, admin }: {
  vacancy: Vacancy; onClose: () => void; onImported: (added: number) => void; admin: boolean
}) {
  const toast = useToast()
  const [sources, setSources] = useState<SourceBrief[] | null>(null)
  const [sid, setSid] = useState('')
  const [q, setQ] = useState<SourceSearchIn>({ text: vacancy.title, area: '', experience: '', salary_from: null, salary_to: null,
    period_days: 0, order_by: 'relevance', page: 0, per_page: 20 })
  const [res, setRes] = useState<SourceSearchPage | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState<'' | 'search' | 'import'>('')
  const [error, setError] = useState('')

  useEffect(() => {
    api.enabledSources().then((list) => {
      setSources(list)
      const first = list.find((x) => x.connected) ?? list[0]
      if (first) { setSid(first.id); setQ((v) => ({ ...v, area: first.default_area })) }
    }).catch((e) => setError((e as Error).message))
  }, [])

  const src = sources?.find((x) => x.id === sid)
  const pickSource = (id: string) => {
    const source = sources?.find((x) => x.id === id)
    setSid(id); setRes(null); setPicked([])
    if (source) setQ((v) => ({ ...v, area: source.default_area, page: 0 }))
  }
  const search = async (page = 0) => {
    if (!src) return
    setBusy('search'); setError('')
    try {
      setRes(await api.searchSource(vacancy.id, src.id, { ...q, text: q.text.trim(), area: q.area.trim(), page }))
      setQ((v) => ({ ...v, page }))
    } catch (e) { setError((e as Error).message) } finally { setBusy('') }
  }
  const toggle = (id: string) => setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : p.length >= MAX_PICK ? p : [...p, id])
  const doImport = async () => {
    if (!src || !picked.length) return
    setBusy('import'); setError('')
    try {
      const result = await api.importFromSource(vacancy.id, src.id, picked)
      if (result.errors.length) toast(<>{tr`Добавлено ${result.candidates.length}, не добавлено ${result.errors.length}:`}<br />{result.errors.map((e) => `${e.file_name}: ${e.error}`).join('; ')}</>, result.candidates.length ? 'info' : 'error')
      else toast(tr`Добавлено ${result.candidates.length} ${plural(result.candidates.length, 'резюме', 'резюме', 'резюме')}: идёт анализ`, 'ok')
      const added = new Set(picked.filter((id) => !result.errors.some((e) => e.file_name.endsWith(`: ${id}`))))
      setRes((v) => v && { ...v, items: v.items.map((x) => added.has(x.id) ? { ...x, imported: true } : x) })
      setPicked([])
      if (result.candidates.length) onImported(result.candidates.length)
    } catch (e) { setError((e as Error).message) } finally { setBusy('') }
  }

  const noReqs = vacancy.requirements.length === 0
  return (
    <Sheet title={tr('Найти кандидатов на площадках')} size="wide" onClose={onClose} foot={sources?.length ? <>
      <span className="muted small" style={{ marginRight: 'auto' }}>{picked.length ? tr`Выбрано ${picked.length} из ${MAX_PICK} возможных за раз` : tr('Отметьте резюме, чтобы добавить их в вакансию')}</span>
      <button type="button" className="btn" onClick={onClose}>{tr('Закрыть')}</button>
      <button className="btn primary" disabled={!picked.length || busy !== '' || noReqs} onClick={doImport}>
        {busy === 'import' ? tr('Добавляю…') : tr`Добавить в вакансию${picked.length ? ` (${picked.length})` : ''}`}</button>
    </> : undefined}>
      {sources === null && !error && <p className="muted">{tr('Загрузка…')}</p>}
      {sources?.length === 0 && <div className="empty small stack-s">
        <p style={{ margin: 0 }}>{tr('Площадки с резюме не подключены.')}</p>
        <p style={{ margin: 0 }}>{admin ? <a href="#/settings/sources" onClick={onClose}>{tr('Подключить hh.ru или SuperJob в настройках')}</a>
          : tr('Попросите администратора подключить hh.ru или SuperJob в настройках организации.')}</p>
      </div>}
      {sources && sources.length > 0 && <>
        {noReqs && <div className="notice n-warn small">{tr('У вакансии нет требований: сначала добавьте их, иначе резюме не с чем сравнивать.')}</div>}
        <SearchForm sources={sources} src={src} sid={sid} q={q} busy={busy} onSource={pickSource} onChange={(patch) => setQ({ ...q, ...patch })} onSearch={() => search(0)} />
        {src && <SourceTrouble src={src} admin={admin} />}
        <p className="muted small" style={{ margin: 0 }}>{tr('Поиск тратит доступ компании к базе резюме на площадке. Выдача не сохраняется в программе: сохраняются только добавленные резюме, без ФИО, возраста, пола и фото.')}</p>
        {error && <p className="error-box" role="alert">{error}</p>}
        {res && <SearchResults res={res} picked={picked} idle={busy === ''} site={SOURCE_LABEL[src?.kind ?? ''] ?? tr('площадке')} onPage={search} onToggle={toggle} />}
      </>}
    </Sheet>
  )
}

function SearchForm({ sources, src, sid, q, busy, onSource, onChange, onSearch }: {
  sources: SourceBrief[]; src: SourceBrief | undefined; sid: string; q: SourceSearchIn; busy: '' | 'search' | 'import'
  onSource: (id: string) => void; onChange: (patch: Partial<SourceSearchIn>) => void; onSearch: () => void
}) {
  return (
    <form className="src-form" onSubmit={(e) => { e.preventDefault(); onSearch() }}>
      <label className="field">{tr('Площадка')}
        <select value={sid} onChange={(e) => onSource(e.target.value)}>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}{!s.connected ? tr(' — не подключена') : ''}</option>)}
        </select>
      </label>
      <label className="field src-text">{tr('Что ищем')}
        <input type="search" required maxLength={500} value={q.text} onChange={(e) => onChange({ text: e.target.value })} data-autofocus="" />
      </label>
      <label className="field">{tr('Регион')}
        <input maxLength={64} value={q.area} onChange={(e) => onChange({ area: e.target.value })} placeholder={src?.kind === 'hh' ? tr('номер региона hh.ru') : tr('город')} />
      </label>
      <label className="field">{tr('Опыт')}
        <select value={q.experience} onChange={(e) => onChange({ experience: e.target.value as SourceExperience })}>
          {EXPERIENCE.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
      </label>
      <label className="field">{tr('Зарплата от, ₽')}
        <input type="number" min={0} step={1000} value={q.salary_from ?? ''} onChange={(e) => onChange({ salary_from: e.target.value ? Math.max(0, Number(e.target.value)) : null })} />
      </label>
      <label className="field">{tr('до, ₽')}
        <input type="number" min={0} step={1000} value={q.salary_to ?? ''} onChange={(e) => onChange({ salary_to: e.target.value ? Math.max(0, Number(e.target.value)) : null })} />
      </label>
      <label className="field">{tr('Обновлено')}
        <select value={q.period_days} onChange={(e) => onChange({ period_days: Number(e.target.value) })}>
          {PERIODS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
      </label>
      <label className="field">{tr('Порядок')}
        <select value={q.order_by} onChange={(e) => onChange({ order_by: e.target.value as SourceOrder })}>
          {ORDER.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
      </label>
      <div className="src-go"><button type="submit" className="btn primary" disabled={busy !== '' || !src?.connected}><Icon name="search" />{busy === 'search' ? tr('Ищу…') : tr('Найти')}</button></div>
    </form>
  )
}

function SourceTrouble({ src, admin }: { src: SourceBrief; admin: boolean }) {
  if (!src.connected) {
    return <div className="notice n-warn small">{tr`Площадка «${src.name}» не подключена${src.status_error ? `: ${src.status_error}` : ''}. ${admin ? tr('Войдите на площадке в разделе «Настройки → Площадки с резюме».') : tr('Попросите администратора войти на площадке.')}`}</div>
  }
  return src.status === 'error' && src.status_error ? <div className="notice n-warn small">{src.status_error}</div> : null
}

function SearchResults({ res, picked, idle, site, onPage, onToggle }: {
  res: SourceSearchPage; picked: string[]; idle: boolean; site: string; onPage: (page: number) => void; onToggle: (id: string) => void
}) {
  return (
    <section className="stack-s" aria-label={tr('Найденные резюме')}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{tr`Найдено ${res.found.toLocaleString(LOCALE)} ${plural(res.found, 'резюме', 'резюме', 'резюме')}`}</h2>
        {res.pages > 1 && <div className="row small">
          <button className="btn sm" disabled={!idle || res.page <= 0} onClick={() => onPage(res.page - 1)}>{tr('Назад')}</button>
          <span>{tr`страница ${res.page + 1} из ${res.pages}`}</span>
          <button className="btn sm" disabled={!idle || res.page + 1 >= res.pages} onClick={() => onPage(res.page + 1)}>{tr('Дальше')}</button>
        </div>}
      </div>
      {res.items.length === 0 ? <div className="empty small">{tr('Ничего не нашлось. Попробуйте другие слова или уберите фильтры.')}</div>
        : <ul className="src-results">
          {res.items.map((it) => <FoundResume key={it.id} it={it} on={picked.includes(it.id)} full={picked.length >= MAX_PICK} site={site} onToggle={() => onToggle(it.id)} />)}
        </ul>}
    </section>
  )
}

function FoundResume({ it, on, full, site, onToggle }: { it: SourceSearchPage['items'][number]; on: boolean; full: boolean; site: string; onToggle: () => void }) {
  return (
    <li className={on ? 'on' : undefined}>
      <label className="src-pick">
        <input type="checkbox" checked={on || it.imported} disabled={it.imported || (!on && full)}
          onChange={onToggle} aria-label={tr`Выбрать: ${it.title}`} />
      </label>
      <div className="src-body">
        <div className="row"><span className="b">{it.title || tr('Без названия')}</span>
          {it.imported && <span className="badge bd-good">{tr('уже в вакансии')}</span>}
          {it.salary && <span className="badge bd-info">{it.salary}</span>}</div>
        <div className="muted small">{[it.area, it.experience_months !== null && tr`опыт ${years(it.experience_months)}`,
          it.updated_at && tr`обновлено ${new Date(it.updated_at).toLocaleDateString(LOCALE)}`].filter(Boolean).join(' · ')}</div>
        {Boolean(it.recent_jobs.length) && <div className="small">{it.recent_jobs.join(' · ')}</div>}
      </div>
      {it.url && <a className="btn-link small" href={it.url} target="_blank" rel="noreferrer noopener">{tr`На ${site}`}</a>}
    </li>
  )
}

// ---------- Откуда кандидат и его контакты ----------
export function SourceBadge({ c }: { c: Pick<Candidate, 'source' | 'source_url'> }) {
  if (!c.source || c.source === 'upload') return null
  const label = SOURCE_LABEL[c.source] ?? c.source
  return c.source_url
    ? <a className="badge bd-acc src-badge" href={c.source_url} target="_blank" rel="noreferrer noopener" title={tr`Открыть резюме на ${label}`}
        onClick={(e) => e.stopPropagation()}>{label}</a>
    : <span className="badge bd-acc src-badge">{label}</span>
}

export function ContactsButton({ c }: { c: Pick<Candidate, 'id' | 'source'> }) {
  const ask = useConfirm()
  const [list, setList] = useState<SourceContact[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setList(null); setError('') }, [c.id])
  if (!c.source || c.source === 'upload') return null
  const label = SOURCE_LABEL[c.source] ?? c.source
  const open = async () => {
    if (!await ask({ title: tr('Открыть контакты кандидата?'), ok: tr('Открыть контакты'),
      text: tr`Программа запросит контакты на ${label}. Это может расходовать платный лимит вашей компании на площадке. Контакты покажутся здесь и не сохранятся в программе; факт открытия попадёт в журнал.` })) return
    setBusy(true); setError('')
    try { setList((await api.openContacts(c.id)).contacts) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  if (list) {
    return (
      <div className="src-contacts small" aria-label={tr('Контакты кандидата')}>
        {list.length === 0 ? <span className="muted">{tr('Кандидат не указал контакты или скрыл их.')}</span>
          : keyed(list, (x) => `${x.kind} ${x.value}`).map(({ key, item: x }) => <span key={key}><span className="muted">{x.label}:</span>{' '}
            {x.kind === 'email' ? <a href={`mailto:${x.value}`}>{x.value}</a> : x.kind === 'phone' ? <a href={`tel:${x.value.replace(/[^\d+]/g, '')}`}>{x.value}</a> : x.value}</span>)}
      </div>
    )
  }
  return (
    <span className="src-contacts">
      <button className="btn sm" disabled={busy} onClick={open}>{busy ? tr('Запрашиваю…') : tr('Показать контакты')}</button>
      {error && <span className="tag-bad-fg small">{error}</span>}
    </span>
  )
}

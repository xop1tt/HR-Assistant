import { tr } from '../i18n'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { isDesktop } from '../desktop'
import { setLeaveGuard } from '../router'
import { noop } from '../noop'

// Несохранённые изменения в окне настроек. Раздел правит черновик и сообщает о нём через useUnsaved;
// внизу окна появляется плашка «Сохранить / Сбросить». Пока черновик есть, уйти из раздела или закрыть
// окно нельзя: плашка трясётся (см. setLeaveGuard в router.ts).

type Draft = { save: () => Promise<void>; reset: () => void }
type UnsavedApi = { set: (id: string, d: RefObject<Draft> | null) => void; saveAll: () => Promise<void> }
const Ctx = createContext<UnsavedApi>({ set: noop, saveAll: () => Promise.resolve() })

/**
 * Черновик раздела. save бросает Error с понятным текстом, если сохранить не удалось: его покажет плашка.
 * Возвращает «сохранить всё» — для отправки формы клавишей Enter.
 */
export function useUnsaved(dirty: boolean, save: () => Promise<void>, reset: () => void): () => Promise<void> {
  const { set, saveAll } = useContext(Ctx)
  const id = useId()
  const latest = useRef<Draft>({ save, reset })
  latest.current = { save, reset }
  useEffect(() => {
    if (!dirty) return undefined
    set(id, latest)
    return () => set(id, null)
  }, [dirty, id, set])
  return saveAll
}

/** Область с черновиками: содержимое раздела и плашка под ним. content — куда вернуть фокус после плашки. */
export function UnsavedArea({ content, children }: { content: RefObject<HTMLElement | null>; children: ReactNode }) {
  const drafts = useRef(new Map<string, RefObject<Draft>>())
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [nudged, setNudged] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const timer = useRef(0)

  const set = useCallback((id: string, d: RefObject<Draft> | null) => {
    if (d) { drafts.current.set(id, d); setDone(false) }
    else drafts.current.delete(id)
    setDirty(drafts.current.size > 0)
    if (!drafts.current.size) { setError(''); setNudged(false) }
  }, [])

  const nudge = useCallback(() => {
    setNudged(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNudged(false), 1600)
    // Web Animations: тряска начинается заново при каждой попытке, даже если прошлая ещё идёт.
    const calm = document.documentElement.classList.contains('reduce-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!calm) {
      bar.current?.animate([0, -12, 11, -9, 8, -5, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 480, easing: 'ease-out' })
    }
  }, [])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  useEffect(() => {
    const clearGuard = setLeaveGuard(() => {
      if (!drafts.current.size) return true
      nudge()
      return false
    })
    // Закрытие или обновление вкладки браузера. В настольной программе не нужно: там команды программе
    // тоже идут переходом на служебный адрес, а крестик окна только прячет его в трей.
    const unload = (e: BeforeUnloadEvent) => { if (drafts.current.size) { e.preventDefault(); nudge() } }
    if (!isDesktop()) window.addEventListener('beforeunload', unload)
    return () => { clearGuard(); window.removeEventListener('beforeunload', unload) }
  }, [nudge])

  const saveAll = useCallback(async () => {
    if (saving.current || !drafts.current.size) return
    saving.current = true
    setBusy(true); setError('')
    try {
      // Копия списка: сохранённый черновик может убрать себя из него.
      // oxlint-disable-next-line no-await-in-loop -- по очереди: ошибка останавливает остальные
      for (const d of Array.from(drafts.current.values())) await d.current.save()
      setDone(true)
      content.current?.focus()
    } catch (e) {
      setError((e as Error).message || tr('Не удалось сохранить'))
    } finally { saving.current = false; setBusy(false) }
  }, [content])
  const resetAll = () => {
    for (const d of Array.from(drafts.current.values())) d.current.reset()
    content.current?.focus()
  }

  return (
    <Ctx.Provider value={{ set, saveAll }}>
      {children}
      <span className="sr-only" role="status">{done ? tr('Изменения сохранены') : ''}</span>
      {dirty && <div ref={bar} className={nudged ? 'unsaved nudged' : 'unsaved'} role="region" aria-label={tr('Несохранённые изменения')}>
        <div className="unsaved-text">
          <div role="status">{tr('Есть несохранённые изменения. Сохранить?')}</div>
          {error && <div className="unsaved-error" role="alert">{error}</div>}
          {nudged && <span className="sr-only" role="alert">{tr('Сначала сохраните или сбросьте изменения')}</span>}
        </div>
        <button type="button" className="btn ghost" disabled={busy} onClick={resetAll}>{tr('Сбросить')}</button>
        <button type="button" className="btn primary" disabled={busy} onClick={saveAll}>{busy ? tr('Сохраняю…') : tr('Сохранить')}</button>
      </div>}
    </Ctx.Provider>
  )
}

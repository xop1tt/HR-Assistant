import { tr } from '../i18n'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useLater } from '../later'
import { noop } from '../noop'

// Общие слои интерфейса: окно поверх страницы (Sheet), подтверждения и короткие уведомления.
// Заменяют браузерные alert/confirm: те выглядят чужеродно и в настольной программе блокируют окно.

// Режим показа Sheet: окном поверх страницы или страницей внутри раздела «Настройки».
export const SheetMode = createContext<'modal' | 'page'>('modal')

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Фокус внутри окна, Esc закрывает, после закрытия фокус возвращается туда, где был.
export function useDialogFocus(ref: React.RefObject<HTMLElement | null>, onEscape?: () => void) {
  const esc = useRef(onEscape)
  esc.current = onEscape
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const node = ref.current
    const first = node?.querySelector<HTMLElement>('[data-autofocus]') ?? node?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (!node) return
      if (e.key === 'Escape' && esc.current) { e.stopPropagation(); esc.current(); return }
      if (e.key !== 'Tab') return
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null)
      if (!items.length) return
      const head = items[0], tail = items.at(-1)
      if (e.shiftKey && document.activeElement === head) { e.preventDefault(); tail?.focus() }
      else if (!e.shiftKey && document.activeElement === tail) { e.preventDefault(); head?.focus() }
    }
    node?.addEventListener('keydown', onKey)
    return () => { node?.removeEventListener('keydown', onKey); prev?.focus?.() }
  }, [ref])
}

export function Sheet({ title, onClose, closeLabel = tr('Закрыть'), size, children, foot, head }: {
  title: ReactNode; onClose: () => void; closeLabel?: string; size?: 'wide' | 'narrow'
  children: ReactNode; foot?: ReactNode; head?: ReactNode
}) {
  const mode = useContext(SheetMode)
  const id = useId()
  if (mode === 'page') {
    return (
      <section className="page-sheet" aria-labelledby={id}>
        <header className="page-head"><h1 id={id}>{title}</h1></header>
        {head}
        <div className="stack">{children}</div>
        {foot && <div className="page-foot">{foot}</div>}
      </section>
    )
  }
  return <Modal id={id} title={title} onClose={onClose} closeLabel={closeLabel} size={size} head={head} foot={foot}>{children}</Modal>
}

function Modal({ id, title, onClose, closeLabel, size, head, foot, children }: {
  id: string; title: ReactNode; onClose: () => void; closeLabel: string
  size?: 'wide' | 'narrow'; head?: ReactNode; foot?: ReactNode; children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref, onClose)
  return (
    <div className="wizard">
      <div ref={ref} className={`wizard-card${size ? ` ${size}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={id}>
        <header className="wizard-head">
          <h1 id={id}>{title}</h1>
          <button className="btn ghost sm" onClick={onClose}>{closeLabel}</button>
        </header>
        {head}
        <div className="wizard-body stack">{children}</div>
        {foot && <footer className="wizard-foot">{foot}</footer>}
      </div>
    </div>
  )
}

// ---------- Подтверждения ----------
type ConfirmOpts = { title: string; text?: ReactNode; ok: string; cancel?: string; danger?: boolean }
type ConfirmFn = (o: ConfirmOpts) => Promise<boolean>
const ConfirmCtx = createContext<ConfirmFn>(() => Promise.resolve(false))
export const useConfirm = () => useContext(ConfirmCtx)

// ---------- Уведомления ----------
type ToastKind = 'ok' | 'error' | 'info'
type Toast = { id: number; text: ReactNode; kind: ToastKind }
type ToastFn = (text: ReactNode, kind?: ToastKind) => void
const ToastCtx = createContext<ToastFn>(noop)
export const useToast = () => useContext(ToastCtx)

export function OverlayProvider({ children }: { children: ReactNode }) {
  const [ask, setAsk] = useState<(ConfirmOpts & { done: (v: boolean) => void }) | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const seq = useRef(0)
  const later = useLater()

  const confirm = useCallback<ConfirmFn>((o) => new Promise((done) => setAsk({ ...o, done })), [])
  const close = (v: boolean) => { ask?.done(v); setAsk(null) }

  const drop = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])
  const toast = useCallback<ToastFn>((text, kind = 'ok') => {
    const id = ++seq.current
    setToasts((t) => [...t.slice(-3), { id, text, kind }])
    // Ошибки висят, пока их не закроют: их нужно успеть прочитать.
    if (kind !== 'error') later(() => drop(id), 4500)
  }, [drop, later])

  return (
    <ConfirmCtx.Provider value={confirm}>
      <ToastCtx.Provider value={toast}>
        {children}
        {ask && <ConfirmDialog {...ask} onAnswer={close} />}
        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast t-${t.kind}`} role={t.kind === 'error' ? 'alert' : undefined}>
              <span className="grow">{t.text}</span>
              <button className="toast-x" aria-label={tr('Закрыть уведомление')} onClick={() => drop(t.id)}>×</button>
            </div>
          ))}
        </div>
      </ToastCtx.Provider>
    </ConfirmCtx.Provider>
  )
}

function ConfirmDialog({ title, text, ok, cancel = tr('Отмена'), danger, onAnswer }: ConfirmOpts & { onAnswer: (v: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  useDialogFocus(ref, () => onAnswer(false))
  return (
    <div className="wizard confirm-layer" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onAnswer(false) }}>
      <div ref={ref} className="wizard-card narrow" role="alertdialog" aria-modal="true" aria-labelledby={id}>
        <header className="wizard-head"><h1 id={id}>{title}</h1></header>
        {text && <div className="wizard-body"><div className="muted">{text}</div></div>}
        <footer className="wizard-foot end">
          <button className="btn" data-autofocus onClick={() => onAnswer(false)}>{cancel}</button>
          <button className={danger ? 'btn danger-solid' : 'btn primary'} onClick={() => onAnswer(true)}>{ok}</button>
        </footer>
      </div>
    </div>
  )
}

// ---------- Меню «…» ----------
// floating — меню в таблице: показываем его поверх страницы (position: fixed), чтобы прокрутка
// таблицы его не обрезала; у нижнего края экрана меню открывается вверх.
export function MenuButton({ label, children, icon, className = 'icon-btn', listClassName = '', title, floating, align = 'right' }: {
  label: string; children: (close: () => void) => ReactNode; icon?: ReactNode; className?: string; listClassName?: string; title?: string
  floating?: boolean; align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<React.CSSProperties | undefined>()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const scroll = () => setOpen(false)
    document.addEventListener('mousedown', off)
    document.addEventListener('keydown', key)
    if (floating) { window.addEventListener('scroll', scroll, true); window.addEventListener('resize', scroll) }
    return () => {
      document.removeEventListener('mousedown', off); document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', scroll)
    }
  }, [open, floating])
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!open && floating) {
      const box = e.currentTarget.getBoundingClientRect()
      const up = box.bottom + 280 > window.innerHeight && box.top > 280
      const side = align === 'left' ? { left: box.left, right: 'auto' } : { right: window.innerWidth - box.right }
      setPos({ position: 'fixed', ...side, ...(up ? { bottom: window.innerHeight - box.top + 6, top: 'auto' } : { top: box.bottom + 6 }) })
    }
    setOpen(!open)
  }
  return (
    // Клик внутри меню не должен открывать строку таблицы, в которой стоит кнопка.
    <div className="menu" ref={ref} role="presentation" onClick={(e) => e.stopPropagation()}>
      <button className={className} aria-label={label} title={title ?? label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {icon ?? <span aria-hidden="true" className="dots">⋯</span>}
      </button>
      {open && <div className={`menu-list ${listClassName}`} role="menu" style={floating ? pos : undefined}>{children(() => setOpen(false))}</div>}
    </div>
  )
}

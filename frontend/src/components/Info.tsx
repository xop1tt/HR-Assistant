import { tr } from '../i18n'
import { keyed } from '../keys'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

// Значок «i» с подробным пояснением. Короткий текст рядом с полем говорит, что будет; подробности — здесь.
// Открывается наведением, клавиатурой или нажатием (тогда остаётся, пока не нажмут ещё раз, мимо или Esc).
// Тексты — в help.ts. Абзацы разделены переводом строки.
export function Info({ about, text }: { about: string; text: string }) {
  const [open, setOpen] = useState<'' | 'hover' | 'pinned'>('')
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const timer = useRef(0)
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' })
  const id = useId()

  const later = (v: '' | 'hover', ms: number) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen((cur) => (cur === 'pinned' ? cur : v)), ms)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])

  // Под значком, а если внизу не помещается — над ним; по бокам не выходит за окно.
  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) return
    const anchor = btn.current.getBoundingClientRect(), popup = pop.current.getBoundingClientRect()
    const left = Math.max(12, Math.min(anchor.left + anchor.width / 2 - 28, window.innerWidth - popup.width - 12))
    const below = anchor.bottom + 8
    const top = below + popup.height > window.innerHeight - 12 && anchor.top - 8 - popup.height > 12 ? anchor.top - 8 - popup.height
      : Math.max(12, Math.min(below, window.innerHeight - popup.height - 12))
    setPos({ left, top })
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    // capture: Esc закрывает подсказку, а не окно, в котором она открыта.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen('') } }
    const off = (e: MouseEvent) => { if (!btn.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen('') }
    const scroll = (e: Event) => { if (!pop.current?.contains(e.target as Node)) setOpen('') }
    window.addEventListener('keydown', key, true)
    window.addEventListener('mousedown', off, true)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', scroll)
    return () => {
      window.removeEventListener('keydown', key, true); window.removeEventListener('mousedown', off, true)
      window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', scroll)
    }
  }, [open])

  return (
    <>
      <button ref={btn} type="button" className={open ? 'info on' : 'info'} aria-label={tr`Подробнее: ${about}`} aria-expanded={Boolean(open)} aria-describedby={open ? id : undefined}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); window.clearTimeout(timer.current); setOpen((v) => (v === 'pinned' ? '' : 'pinned')) }}
        onMouseEnter={() => later('hover', 180)} onMouseLeave={() => later('', 200)}
        onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) later('hover', 0) }} onBlur={() => later('', 0)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4M8 4.8v.01" /></svg>
      </button>
      {open && createPortal(
        <div ref={pop} id={id} role="tooltip" className="info-pop" style={pos} onClick={(e) => e.stopPropagation()}
          onMouseEnter={() => window.clearTimeout(timer.current)} onMouseLeave={() => later('', 200)}>
          <b>{about}</b>
          {keyed(text.split('\n'), String).map(({ key, item }) => <p key={key}>{item}</p>)}
        </div>, document.body)}
    </>
  )
}

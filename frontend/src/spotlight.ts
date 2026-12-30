// Показать настройку, на которую ведёт ссылка из «Помощи»: прокрутить к ней, подсветить и поставить туда фокус.
// Раздел сначала загружает данные, поэтому строку ждём; пока он дорисовывается, держим её на месте.
const WAIT = 5000, SETTLE = 600, HOLD = 1200, GLOW = 3500

/** other — соседняя настройка на случай, если нужной сейчас нет; тогда зовём onOther. Возвращает отмену. */
export function spotlight(root: HTMLElement, name: string, other: string | undefined, onOther: () => void): () => void {
  const at = (n: string) => root.querySelector<HTMLElement>(`[data-set="${CSS.escape(n)}"]`)
  const timers: number[] = []
  let shown: HTMLElement | null = null, touched = false, wait: number | undefined
  const hands = () => { touched = true }
  let seen: MutationObserver | null = null
  const stop = () => {
    seen?.disconnect()
    for (const e of ['wheel', 'pointerdown', 'keydown'] as const) root.removeEventListener(e, hands)
  }
  const place = () => {
    if (!shown || touched) return
    const box = root.getBoundingClientRect(), target = shown.getBoundingClientRect()
    // Высокий блок показываем с начала, под закреплённым заголовком; остальное — посередине.
    const top = target.height > box.height * .6 ? 76 : (box.height - target.height) / 2
    root.scrollTop += target.top - box.top - top
  }
  const show = (el: HTMLElement) => {
    shown = el
    window.clearTimeout(wait)
    place()
    el.tabIndex = -1
    el.focus({ preventScroll: true })
    el.dataset.flash = ''
    timers.push(window.setTimeout(() => { delete el.dataset.flash }, GLOW), window.setTimeout(stop, HOLD))
  }
  const look = () => {
    if (shown) { place(); return }
    const el = at(name)
    if (el) { show(el); return }
    if (other && !wait && at(other)) {
      wait = window.setTimeout(() => { const found = at(other); if (found && !shown) { show(found); onOther() } }, SETTLE)
    }
  }
  seen = new MutationObserver(look)
  seen.observe(root, { childList: true, subtree: true })
  for (const e of ['wheel', 'pointerdown', 'keydown'] as const) root.addEventListener(e, hands, { passive: true })
  timers.push(window.setTimeout(() => { if (!shown) stop() }, WAIT))
  look()
  return () => { stop(); window.clearTimeout(wait); timers.forEach((t) => window.clearTimeout(t)); if (shown) delete shown.dataset.flash }
}

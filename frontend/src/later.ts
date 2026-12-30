import { useCallback, useEffect, useRef } from 'react'

/** setTimeout, который не срабатывает, если экран уже закрыт. */
export function useLater() {
  const timers = useRef(new Set<number>())
  useEffect(() => {
    const all = timers.current
    return () => { for (const t of all) window.clearTimeout(t); all.clear() }
  }, [])
  return useCallback((run: () => void, ms: number) => {
    const timer = window.setTimeout(() => { timers.current.delete(timer); run() }, ms)
    timers.current.add(timer)
  }, [])
}

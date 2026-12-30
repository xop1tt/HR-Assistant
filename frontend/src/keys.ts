import { useRef } from 'react'

/**
 * Ключи для списка без своих id: по содержимому, а одинаковые строки различаются счётчиком.
 * Номер строки ключом не годится: при вставке в начало React переставил бы состояние чужих строк.
 */
export function keyed<T>(list: readonly T[], textOf: (item: T) => string): { key: string; item: T }[] {
  const seen = new Map<string, number>()
  return list.map((item) => {
    const text = textOf(item)
    const count = (seen.get(text) ?? 0) + 1
    seen.set(text, count)
    return { key: count > 1 ? `${text}#${count}` : text, item }
  })
}

/**
 * Постоянные ключи строк, которые человек правит сам: содержимое меняется при каждом нажатии, поэтому ключ отдельный.
 * drop(i) вызывают вместе с удалением строки, иначе фокус и состояние достались бы соседней.
 */
export function useRowKeys(count: number): { keys: readonly number[]; drop: (index: number) => void } {
  const keys = useRef<number[]>([])
  const next = useRef(0)
  while (keys.current.length < count) { keys.current.push(next.current); next.current += 1 }
  if (keys.current.length > count) keys.current.length = count
  return { keys: keys.current, drop: (index) => { keys.current.splice(index, 1) } }
}

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { keyed, useRowKeys } from '../src/keys'

describe('ключи строк', () => {
  it('одинаковые строки получают разные ключи', () => {
    expect(keyed(['а', 'б', 'а', 'а'], String).map((x) => x.key)).toEqual(['а', 'б', 'а#2', 'а#3'])
  })
  it('при удалении строки ключи остальных не меняются', () => {
    const { result, rerender } = renderHook(({ count }) => useRowKeys(count), { initialProps: { count: 3 } })
    const [first, second, third] = result.current.keys
    act(() => result.current.drop(1))
    rerender({ count: 2 })
    expect(result.current.keys).toEqual([first, third])
    rerender({ count: 3 })
    expect(result.current.keys).toEqual([first, third, expect.any(Number)])
    expect(result.current.keys[2]).not.toBe(second)
  })
  it('список стал короче сам: лишние ключи забыты', () => {
    const { result, rerender } = renderHook(({ count }) => useRowKeys(count), { initialProps: { count: 3 } })
    rerender({ count: 1 })
    expect(result.current.keys).toHaveLength(1)
  })
})

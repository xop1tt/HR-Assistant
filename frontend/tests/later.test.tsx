import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OverlayProvider, useToast } from '../src/components/Overlay'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function Buttons() {
  const toast = useToast()
  return <><button onClick={() => toast('Сохранено')}>успех</button><button onClick={() => toast('Нет связи', 'error')}>ошибка</button></>
}

it('уведомление гаснет само, ошибка ждёт, пока её закроют', () => {
  render(<OverlayProvider><Buttons /></OverlayProvider>)
  fireEvent.click(screen.getByText('успех'))
  fireEvent.click(screen.getByText('ошибка'))
  act(() => { vi.advanceTimersByTime(4500) })
  expect(screen.queryByText('Сохранено')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }))
  expect(screen.queryByText('Нет связи')).toBeNull()
})

it('закрытый экран ничего не меняет потом', () => {
  const { unmount } = render(<OverlayProvider><Buttons /></OverlayProvider>)
  fireEvent.click(screen.getByText('успех'))
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

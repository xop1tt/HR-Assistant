import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDesktop, stopDesktop } from './support/desktop'
import { page } from './support/setup'

const load = () => import('../src/desktop')
afterEach(stopDesktop)

describe('команды настольной программе', () => {
  it('в браузере команды никуда не уходят', async () => {
    stopDesktop()
    const d = await load()
    await expect(d.desktopCommand('check')).resolves.toMatch('только в настольной программе')
    expect(page.assigned).toEqual([])
    expect(d.hasOwnTitleBar()).toBe(false)
    const off = d.onDesktopOpen(() => {})
    off()
    expect(window.__hraDesktopOpen).toBeUndefined()
  })
  it('идут по одной, с параметрами, и возвращают ошибку программы', async () => {
    const program = startDesktop()
    program.errors.install = 'Нет места на диске'
    const d = await load()
    const answers = await Promise.all([d.desktopCommand('save', { channel: 'beta', auto_install: false, auto_download: true }), d.desktopCommand('install')])
    expect(answers).toEqual(['', 'Нет места на диске'])
    expect(program.commands).toEqual([{ cmd: 'save', params: { channel: 'beta', auto_install: '0', auto_download: '1' } }, { cmd: 'install', params: {} }])
  })
  it('молчание программы не вешает интерфейс', async () => {
    vi.useFakeTimers()
    const program = startDesktop()
    program.silent = true
    const d = await load()
    const wait = d.desktopCommand('check')
    await vi.advanceTimersByTimeAsync(8000)
    await expect(wait).resolves.toMatch('Программа не ответила')
  })
  it('чужие сообщения состояние не меняют', async () => {
    startDesktop()
    const d = await load()
    window.__hraDesktopState?.({ type: 'other' } as never)
    expect(d.desktopState()).toBeNull()
  })
  it('состояние запрашивается само и обновляется', async () => {
    const program = startDesktop({ app_version: '1.0.0' })
    const d = await load()
    const { result, unmount } = renderHook(() => d.useDesktop())
    await waitFor(() => expect(result.current?.app_version).toBe('1.0.0'))
    program.push({ phase: 'downloading' })
    await waitFor(() => expect(result.current?.phase).toBe('downloading'))
    unmount()
    expect(program.names()).toEqual(['state'])
  })
  it('настройки, закреплённые администратором, известны; у старой программы их нет', async () => {
    const { state } = startDesktop()
    const d = await load()
    expect(d.lockedOf(state).channel).toBe(false)
    expect(d.lockedOf({ ...state, locked: { ...d.lockedOf(state), channel: true } }).channel).toBe(true)
  })
})

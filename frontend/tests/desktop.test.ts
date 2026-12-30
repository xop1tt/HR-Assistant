import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDesktop, stopDesktop } from './support/desktop'
import { page } from './support/setup'
import { noop } from '../src/noop'

const load = () => import('../src/desktop')
afterEach(stopDesktop)

describe('команды настольной программе', () => {
  it('в браузере команды никуда не уходят', async () => {
    stopDesktop()
    const desktop = await load()
    await expect(desktop.desktopCommand('check')).resolves.toMatch('только в настольной программе')
    expect(page.assigned).toEqual([])
    expect(desktop.hasOwnTitleBar()).toBe(false)
    const off = desktop.onDesktopOpen(noop)
    off()
    expect(window.__hraDesktopOpen).toBeUndefined()
  })
  it('идут по одной, с параметрами, и возвращают ошибку программы', async () => {
    const program = startDesktop()
    program.errors.install = 'Нет места на диске'
    const desktop = await load()
    const answers = await Promise.all([desktop.desktopCommand('save', { channel: 'beta', auto_install: false, auto_download: true }), desktop.desktopCommand('install')])
    expect(answers).toEqual(['', 'Нет места на диске'])
    expect(program.commands).toEqual([{ cmd: 'save', params: { channel: 'beta', auto_install: '0', auto_download: '1' } }, { cmd: 'install', params: {} }])
  })
  it('молчание программы не вешает интерфейс', async () => {
    vi.useFakeTimers()
    const program = startDesktop()
    program.silent = true
    const desktop = await load()
    const wait = desktop.desktopCommand('check')
    await vi.advanceTimersByTimeAsync(8000)
    await expect(wait).resolves.toMatch('Программа не ответила')
  })
  it('чужие сообщения состояние не меняют', async () => {
    startDesktop()
    const desktop = await load()
    window.__hraDesktopState?.({ type: 'other' } as never)
    expect(desktop.desktopState()).toBeNull()
  })
  it('состояние запрашивается само и обновляется', async () => {
    const program = startDesktop({ app_version: '1.0.0' })
    const desktop = await load()
    const { result, unmount } = renderHook(() => desktop.useDesktop())
    await waitFor(() => expect(result.current?.app_version).toBe('1.0.0'))
    program.push({ phase: 'downloading' })
    await waitFor(() => expect(result.current?.phase).toBe('downloading'))
    unmount()
    expect(program.names()).toEqual(['state'])
  })
  it('настройки, закреплённые администратором, известны; у старой программы их нет', async () => {
    const { state } = startDesktop()
    const desktop = await load()
    expect(desktop.lockedOf(state).channel).toBe(false)
    expect(desktop.lockedOf({ ...state, locked: { ...desktop.lockedOf(state), channel: true } }).channel).toBe(true)
  })
})

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'vitest'

/** Запустить программу целиком на заданном адресе. Модули берутся после vi.resetModules, если он был. */
export async function openApp(hash = '#/') {
  window.location.hash = hash
  const { default: App } = await import('../../src/App')
  const user = userEvent.setup()
  return { user, ...render(<App />) }
}

export const heading = (name: string | RegExp) => screen.findByRole('heading', { name })
export const button = (name: string | RegExp) => screen.findByRole('button', { name })
export const press = async (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) => user.click(await button(name))
/** Пункт меню «…»: открыть меню и выбрать. */
export async function choose(user: ReturnType<typeof userEvent.setup>, menu: string | RegExp, item: string | RegExp) {
  await user.click(await button(menu))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}
/** Ответить на вопрос в окне подтверждения. */
export async function answer(user: ReturnType<typeof userEvent.setup>, title: string | RegExp, reply: string | RegExp) {
  const box = await screen.findByRole('alertdialog', { name: title })
  await user.click(within(box).getByRole('button', { name: reply }))
}
export const at = (hash: string) => waitFor(() => expect(window.location.hash).toBe(hash))
export const toast = (text: string | RegExp) => waitFor(() => {
  expect(document.querySelector('.toasts')?.textContent).toMatch(text)
})

import { expect, test } from '@playwright/test'
import { newOwner, signUp } from './support'

test('забытый пароль: заявка с экрана входа, ссылка от владельца, новый пароль', async ({ page, browser }) => {
  await signUp(page, newOwner('Василёк'))
  await page.goto('/#/settings/users')
  const staff = newOwner('')
  await page.getByLabel('Email', { exact: true }).fill(staff.email)
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByText(/Временный пароль:/)).toBeVisible()

  const other = await browser.newContext()
  const guest = await other.newPage()
  await guest.goto('/')
  await guest.getByRole('button', { name: 'Не могу войти' }).click()
  await guest.getByLabel('Рабочий email').fill(staff.email)
  await guest.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(guest.getByRole('heading', { name: 'Заявка отправлена' })).toBeVisible()

  await page.reload()
  await page.getByRole('button', { name: 'Выдать ссылку' }).click()
  await page.getByRole('button', { name: 'Создать ссылку для пароля' }).click()
  const link = await page.getByLabel('Ссылка для нового пароля').inputValue()

  // Переход на ту же страницу с другим #адресом её не перезагружает, поэтому ссылку открываем в новой вкладке, как человек.
  const tab = await other.newPage()
  await tab.goto(link)
  await expect(tab.getByText(`Ваш логин: ${staff.email}`)).toBeVisible()
  await tab.getByLabel('Новый пароль', { exact: false }).first().fill(staff.password)
  await tab.getByLabel('Повторите новый пароль').fill(staff.password)
  await tab.getByRole('button', { name: 'Сохранить и войти' }).click()
  await expect(tab.getByRole('navigation', { name: 'Разделы' })).toBeVisible()

  // Второй раз та же ссылка не работает.
  const again = await browser.newContext()
  const stranger = await again.newPage()
  await stranger.goto(link)
  await expect(stranger.getByRole('heading', { name: 'Ссылка не работает' })).toBeVisible()
  await Promise.all([other.close(), again.close()])
})

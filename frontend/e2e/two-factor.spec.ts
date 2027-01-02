import { expect, test, type Page } from '@playwright/test'
import { newOwner, signIn, signUp } from './support'

// Код приложения-аутентификатора, посчитанный отдельно от сервера (RFC 6238): если сошлось здесь, сойдётся и в телефоне.
async function appCode(secret: string, shift = 0): Promise<string> {
  const bits = [...secret.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  const raw = Uint8Array.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)))
  const counter = new DataView(new ArrayBuffer(8))
  counter.setBigUint64(0, BigInt(Math.floor(Date.now() / 30_000) + shift))
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const hash = new DataView(await crypto.subtle.sign('HMAC', key, counter))
  const offset = hash.getUint8(19) & 15
  return String((hash.getUint32(offset) & 0x7FFFFFFF) % 1_000_000).padStart(6, '0')
}

async function signOut(page: Page, name: string) {
  await page.goto('/#/') // меню учётной записи есть на рабочих экранах, а не в настройках
  await page.getByRole('button', { name }).click()
  await page.getByRole('menuitem', { name: 'Выйти' }).click()
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible()
}

test('двухфакторный вход: включить по QR-коду, войти с телефоном и с резервным кодом', async ({ page }) => {
  const owner = newOwner('Ирис')
  await signUp(page, owner)
  await page.goto('/#/settings/account')
  const row = page.locator('[data-set="two-factor"]')
  await row.getByRole('button', { name: 'Включить' }).click()
  await row.getByLabel('Текущий пароль').fill(owner.password)
  await row.getByRole('button', { name: 'Продолжить' }).click()
  const qr = row.getByAltText('QR-код для приложения с кодами')
  await expect(qr).toBeVisible()
  // Картинка действительно нарисовалась: политика безопасности страницы её не заблокировала.
  expect(await qr.evaluate((x: HTMLImageElement) => x.naturalWidth)).toBeGreaterThan(50)
  await row.getByText('Камера не читает?').click()
  const secret = await row.locator('code').innerText()
  await row.getByLabel('Код из приложения').fill(await appCode(secret))
  await row.getByRole('button', { name: 'Включить' }).click()
  const list = row.getByRole('list', { name: 'Резервные коды' }).getByRole('listitem')
  await expect(list).toHaveCount(10)
  const codes = await list.allInnerTexts()
  await row.getByLabel(/Я сохранил/).check()
  await row.getByRole('button', { name: 'Готово' }).click()
  await expect(row.getByText(/Резервных кодов осталось: 10/)).toBeVisible()

  await signOut(page, owner.name)
  await signIn(page, owner.email, owner.password)
  await expect(page.getByRole('heading', { name: 'Подтвердите вход' })).toBeVisible()
  // Одного пароля мало: сеанса ещё нет.
  expect((await page.request.get('/api/vacancies')).status()).toBe(401)
  // Код текущего интервала уже потрачен на включение, поэтому берём следующий: сервер допускает такой сдвиг часов.
  await page.getByLabel('Код из приложения').fill(await appCode(secret, 1))
  await page.getByRole('button', { name: 'Подтвердить' }).click()
  await expect(page.getByRole('heading', { name: /Анна/ })).toBeVisible()

  await signOut(page, owner.name)
  await signIn(page, owner.email, owner.password)
  await page.getByRole('button', { name: 'Нет телефона? Резервный код' }).click()
  await page.getByLabel('Резервный код').fill(codes[0] ?? '')
  await page.getByRole('button', { name: 'Подтвердить' }).click()
  await expect(page.getByRole('heading', { name: /Анна/ })).toBeVisible()
})

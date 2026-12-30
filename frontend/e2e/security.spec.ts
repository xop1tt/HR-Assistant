import { expect, test } from '@playwright/test'
import { createVacancy, newOwner, signIn, signUp } from './support'

test('вход: неверный пароль не пускает, выход завершает сеанс на сервере', async ({ page, context }) => {
  const owner = newOwner('Лютик')
  await signUp(page, owner)
  const [session] = await context.cookies()
  // Скрипт на странице не прочитает сеанс, а чужой сайт не отправит его в запросе.
  expect(session).toMatchObject({ httpOnly: true, sameSite: expect.stringMatching(/Lax|Strict/) })

  await page.getByRole('button', { name: owner.name }).click()
  await page.getByRole('menuitem', { name: 'Выйти' }).click()
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible()
  // Старая cookie после выхода не действует, даже если её сохранили.
  await context.addCookies(session ? [session] : [])
  expect((await page.request.get('/api/vacancies')).status()).toBe(401)

  await signIn(page, owner.email, `${owner.password}-не-тот`)
  await expect(page.getByRole('alert')).toHaveText('Неверный email или пароль')
  await signIn(page, owner.email, owner.password)
  await expect(page.getByRole('heading', { name: /Анна/ })).toBeVisible()
})

test('чужая организация не видит кандидата ни по ссылке, ни по адресу файла', async ({ page, browser }) => {
  await signUp(page, newOwner('Клевер'))
  await createVacancy(page, 'Секретная вакансия', 'Коммерческая разработка на Python', ['strong.txt'])
  await page.getByRole('button', { name: 'Алексей Королёв', exact: true }).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  const link = page.url()
  const file = `/api/candidates/${link.split('/').pop()}/file`
  expect((await page.request.get(file)).status()).toBe(200)

  const stranger = await browser.newContext()
  const other = await stranger.newPage()
  await signUp(other, newOwner('Репейник'))
  await other.goto(link)
  await expect(other.locator('.toasts, [role=alert], .empty').first()).toBeVisible()
  await expect(other.locator('body')).not.toContainText(/Королёв|Секретная вакансия/)
  expect((await other.request.get(file)).status()).toBe(404)
  await stranger.close()
})

test('приглашённый рекрутер работает с вакансиями, но не удаляет их и не видит настроек владельца', async ({ page, browser }) => {
  await signUp(page, newOwner('Мята'))
  const vacancy = await createVacancy(page, 'Бухгалтер', 'Знание 1С')
  await page.goto('/#/settings/users')
  await page.getByRole('button', { name: 'Создать ссылку' }).click()
  const invite = await page.getByLabel('Ссылка-приглашение').inputValue()

  const guest = await browser.newContext()
  const recruiter = await guest.newPage()
  const person = newOwner('')
  await recruiter.goto(invite)
  await recruiter.getByLabel('Ваше имя').fill('Анна Рекрутёр')
  await recruiter.getByLabel('Email').fill(person.email)
  await recruiter.getByLabel('Пароль').fill(person.password)
  await recruiter.getByRole('button', { name: 'Присоединиться' }).click()
  await expect(recruiter.getByRole('heading', { name: /Анна/ })).toBeVisible()

  await recruiter.goto(vacancy)
  await recruiter.getByRole('button', { name: 'Действия с вакансией' }).click()
  await expect(recruiter.getByRole('menuitem', { name: 'Создать копию' })).toBeVisible()
  await expect(recruiter.getByRole('menuitem', { name: 'Удалить вакансию…' })).toHaveCount(0)
  // Скрытой кнопки мало: сервер тоже отказывает, и вакансия остаётся на месте.
  const headers = { 'X-Requested-With': 'hra' }
  expect((await recruiter.request.delete(`/api/vacancies/${vacancy.split('/').pop()}`, { headers })).status()).toBe(403)
  expect((await recruiter.request.get('/api/users')).status()).toBe(403)
  await page.goto(vacancy)
  await expect(page.getByRole('heading', { name: /^Бухгалтер/ })).toBeVisible()
  await guest.close()
})

test('код в названии вакансии и в резюме показывается как текст', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) problems.push(m.text()) })
  await signUp(page, newOwner('Хмель'))
  const title = '<img src=x onerror="window.pwned=9">Вакансия'
  await createVacancy(page, title, 'Коммерческая разработка на Python', ['hostile.txt'])
  await expect(page.getByRole('heading', { name: 'Вакансия' })).toContainText(title)
  await page.getByRole('row').nth(1).getByRole('button').first().click()
  await page.getByRole('tab', { name: 'Текст резюме' }).click()
  await expect(page.getByRole('complementary', { name: 'Резюме' })).toContainText('<script>window.pwned=2</script>')
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false)
  expect(problems).toEqual([])
})

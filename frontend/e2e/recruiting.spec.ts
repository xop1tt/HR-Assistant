import { expect, test } from '@playwright/test'
import { createVacancy, newOwner, signUp } from './support'

test('от регистрации до решения по кандидату', async ({ page }) => {
  await signUp(page, newOwner('Ромашка'))
  const vacancy = await createVacancy(page, 'Python-разработчик', 'Коммерческая разработка на Python', ['strong.txt', 'weak.txt'])

  // Подходящий кандидат оценён выше неподходящего.
  const row = (name: string) => page.getByRole('row').filter({ hasText: name })
  await expect(row('Алексей Королёв')).toContainText('Рекомендован')
  await expect(row('Борис Лужин')).not.toContainText('Рекомендован')

  // Вывод подтверждён цитатой из резюме, а контакты и личные данные модель не видела.
  await row('Алексей Королёв').getByRole('button', { name: 'Алексей Королёв', exact: true }).click()
  const report = page.getByRole('article')
  await expect(report).toContainText('Коммерческая разработка на Python 5 лет')
  await page.getByRole('tab', { name: 'Текст резюме' }).click()
  const seen = page.getByRole('complementary', { name: 'Резюме' })
  await expect(seen.locator('mark').first()).toContainText('Python')
  await expect(seen).not.toContainText(/Королёв|000-00-67|korolev@example\.com|12 марта 1992/)

  // Отказ возможен только с причиной и сохраняется после перезагрузки.
  await page.goto(vacancy)
  await page.getByRole('button', { name: 'Разбор по одному' }).click()
  await expect(page.getByRole('heading', { name: 'Алексей Королёв' })).toBeVisible()
  await page.getByRole('button', { name: 'Пригласить', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Борис Лужин' })).toBeVisible()
  await page.keyboard.press('3')
  await expect(page.getByRole('button', { name: 'Подтвердить отказ' })).toBeDisabled()
  await page.getByRole('radio', { name: 'Недостаточно опыта для задач' }).check()
  await page.getByRole('button', { name: 'Подтвердить отказ' }).click()
  await expect(page.getByRole('heading', { name: 'Очередь разобрана' })).toBeVisible()
  await page.goto(vacancy)
  await page.reload()
  await expect(row('Алексей Королёв')).toContainText('Интервью')
  await expect(row('Борис Лужин')).toContainText('Отказ')
})

test('неподходящий файл отклонён с объяснением, а вакансия остаётся рабочей', async ({ page }) => {
  await signUp(page, newOwner('Василёк'))
  await createVacancy(page, 'Повар', 'Опыт работы поваром')
  const picker = page.locator('input[type=file][accept*=".zip"]')
  await picker.setInputFiles('e2e/server.py')
  await expect(page.locator('.toasts')).toContainText('Не загружены: server.py')
  await picker.setInputFiles('e2e/files/weak.txt')
  await expect(page.getByRole('row').filter({ hasText: 'Борис Лужин' })).toBeVisible()
})

import { expect, type Page } from '@playwright/test'

export type Owner = { organization: string; name: string; email: string; password: string }

/** Новая организация с выдуманным владельцем. Пароль случайный: в коде паролей нет. */
export function newOwner(organization: string): Owner {
  const id = crypto.randomUUID().slice(0, 8)
  return { organization: `${organization} ${id}`, name: 'Анна Смирнова', email: `owner-${id}@example.com`, password: `${crypto.randomUUID()}Aa1` }
}

/** Регистрация организации через экран входа — так же, как её делает человек. */
export async function signUp(page: Page, owner: Owner) {
  await page.goto('/')
  const other = page.getByRole('button', { name: 'Зарегистрировать новую организацию' })
  const company = page.getByLabel('Название компании')
  // На пустом сервере форма регистрации открыта сразу, дальше к ней ведёт ссылка.
  await expect(other.or(company)).toBeVisible()
  if (await other.isVisible()) await other.click()
  await company.fill(owner.organization)
  await page.getByLabel('Ваше имя').fill(owner.name)
  await page.getByLabel('Email').fill(owner.email)
  await page.getByLabel('Пароль').fill(owner.password)
  await page.getByRole('button', { name: 'Создать и войти' }).click()
  await expect(page.getByRole('heading', { name: /Анна/ })).toBeVisible()
}

export async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Пароль').fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
}

/** Вакансия с одним обязательным требованием через мастер; возвращает адрес её страницы. */
export async function createVacancy(page: Page, title: string, requirement: string, files: string[] = []): Promise<string> {
  await page.goto('/#/vacancies')
  await page.getByRole('button', { name: 'Новая вакансия' }).first().click()
  const wizard = page.getByRole('dialog', { name: 'Новая вакансия' })
  await wizard.getByLabel('Название вакансии').fill(title)
  await wizard.getByRole('button', { name: 'Далее' }).click()
  await wizard.getByRole('button', { name: 'Добавить своё требование' }).click()
  await wizard.getByLabel('Требование 1', { exact: true }).fill(requirement)
  await wizard.getByRole('button', { name: 'Далее' }).click()
  if (files.length) await wizard.locator('input[type=file]').setInputFiles(files.map((name) => `e2e/files/${name}`))
  await wizard.getByRole('button', { name: 'Далее' }).click()
  await wizard.getByRole('button', { name: files.length ? 'Создать и запустить анализ' : 'Создать вакансию' }).click()
  await expect(wizard).toBeHidden()
  await expect(page).toHaveURL(/#\/v\/[\w-]+$/)
  return page.url()
}

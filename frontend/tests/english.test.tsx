import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openApp } from './support/app'
import { server } from './support/server'

const RUSSIAN = /[а-яё]/i

beforeEach(() => {
  document.cookie = 'hra_lang=en; path=/'
  server.db.prefs.appearance.language = 'en'
  vi.resetModules()
})
afterEach(() => { vi.resetModules() })

describe('английский интерфейс', () => {
  it('числа, даты и слова — по-английски', async () => {
    const { LANG, LOCALE, plural, tr } = await import('../src/i18n')
    expect([LANG, LOCALE, document.documentElement.lang]).toEqual(['en', 'en-GB', 'en'])
    expect(plural(1, 'кандидат', 'кандидата', 'кандидатов')).toBe('candidate')
    expect(plural(3, 'кандидат', 'кандидата', 'кандидатов')).toBe('candidates')
    expect(plural(2, 'нет', 'в', 'словаре')).toBe('словаре')
    expect(tr('Такого текста в словаре нет')).toBe('Такого текста в словаре нет')
  })
  it('требования собираются и разбираются на языке интерфейса', async () => {
    const { fromRequirements, toRequirements } = await import('../src/components/RequirementFields')
    const texts = ['5+ years of experience: B2B sales', 'English: B2 (upper intermediate) or higher', 'German: native']
    const draft = fromRequirements(texts.map((text) => ({ text, kind: 'must' as const, weight: 2 })))
    expect(draft).toMatchObject({ experience: { years: 5, area: 'B2B sales', weight: 2 }, languages: [{ name: 'English', level: 'B2' }, { name: 'German', level: 'native' }], custom: [] })
    expect(toRequirements(draft).map((r) => r.text)).toEqual(texts)
    // Русская строка остаётся как есть: иначе её текст переписался бы при сохранении.
    const ru = { text: 'Опыт работы от 3 лет: продажи', kind: 'must' as const, weight: 1 }
    expect(toRequirements(fromRequirements([ru]))).toEqual([ru])
  })
  it.each(['#/', '#/vacancies', '#/reports', '#/settings/appearance', '#/settings/ai', '#/settings/ai-limits', '#/settings/sources', '#/settings/users', '#/settings/security', '#/settings/data',
    '#/settings/help', '#/settings/help/ai-budget', '#/settings/support', '#/settings/account'])('%s не содержит русских подписей', async (hash) => {
    await openApp(hash)
    await screen.findAllByRole('heading', { level: 1 })
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
    // Имена, вакансии и ответы сервера не переводятся, поэтому сверяем только кнопки, поля и заголовки.
    const labels = [...document.querySelectorAll('button, label, legend, h1, h2, h3, th')].filter((x) => !x.closest('.lang-switch'))
      .map((x) => `${x.getAttribute('aria-label') ?? ''} ${x.textContent}`)
    const known = /Анна|Петр|Соколов|Дубов|Белов|Лисин|Ким|Менеджер|Бухгалтер|Ромашк|Сотрудник|Русский|Другой сервис|Яндекс|Кто вы|Я сам|Компания|Код каталога/
    expect(labels.filter((x) => RUSSIAN.test(x) && !known.test(x))).toEqual([])
  })
})

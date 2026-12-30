// До первой отрисовки: тема и язык с прошлого раза (cookie), чтобы окно не мигало тёмным или чужим языком.
// Отдельный файл, а не скрипт в index.html: политика безопасности страницы запрещает встроенные скрипты.
{
  const get = (name) => document.cookie.match(`(?:^|; )${name}=([^;]*)`)?.[1] ?? ''
  const theme = get('hra_theme')
  if (theme === 'light' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches)) {
    document.documentElement.setAttribute('data-theme', 'light')
  }
  if (get('hra_lang') === 'en') {
    document.documentElement.lang = 'en'
    document.title = 'AI Recruiting Assistant'
  }
}

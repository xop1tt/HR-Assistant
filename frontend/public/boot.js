// До первой отрисовки: тема и язык с прошлого раза (cookie), чтобы окно не мигало тёмным или чужим языком.
// Отдельный файл, а не скрипт в index.html: политика безопасности страницы запрещает встроенные скрипты.
(function () {
  var get = function (k) { var m = document.cookie.match('(?:^|; )' + k + '=([^;]*)'); return m ? m[1] : '' }
  var theme = get('hra_theme')
  if (theme === 'light' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches)) {
    document.documentElement.setAttribute('data-theme', 'light')
  }
  if (get('hra_lang') === 'en') {
    document.documentElement.lang = 'en'
    document.title = 'AI Recruiting Assistant'
  }
})()

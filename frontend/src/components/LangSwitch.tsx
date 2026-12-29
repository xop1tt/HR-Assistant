import type { Lang } from '../types'
import { LANG, switchLang } from '../i18n'

// Названия языков — на них самих, поэтому не переводятся.
export const LANGS: [Lang, string][] = [['ru', 'Русский'], ['en', 'English']]
/** Язык выбран до входа: после входа он важнее сохранённого в учётной записи (Appearance.tsx). */
export const PICKED = 'hra_lang_picked'

/** Выбор языка на экранах до входа: первый запуск, вход, приглашение. */
export function LangSwitch() {
  return (
    <div className="lang-switch">
      {LANGS.map(([id, label]) => (
        <button key={id} type="button" lang={id} aria-pressed={LANG === id} className={LANG === id ? 'on' : ''}
          onClick={() => { if (id !== LANG) { sessionStorage.setItem(PICKED, '1'); switchLang(id) } }}>{label}</button>
      ))}
    </div>
  )
}

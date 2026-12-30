import { inBackground } from '../inBackground'
import { HELP } from '../help'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { api } from '../api'
import type { Appearance, Lang, Prefs, ThemeChoice, UIState } from '../types'
import { useConfirm, useToast } from './Overlay'
import { SetGroup, SetRow, Toggle } from './SettingsUI'
import { useUnsaved } from './Unsaved'
import { applyTheme, isLight, onThemeChange, rememberTheme } from '../theme'
import { LANG, switchLang, tr } from '../i18n'
import { useRowKeys } from '../keys'
import { desktopCommand, isDesktop } from '../desktop'
import { LANGS, PICKED } from './LangSwitch'
import { noop } from '../noop'

// ---------- Значения по умолчанию и встроенные варианты ----------
export const DEFAULT_APPEARANCE: Appearance = {
  bg_mode: 'none', bg_image: 'graphite', bg_color: '#101317', gradient: ['#141821', '#1d1530'], gradient_angle: 135,
  dim: 55, panel_opacity: 92, blur: false, accent: '#4C8DFF', density: 'normal', font_scale: 100, motion: 'system', contrast: 'normal',
  theme: 'dark', language: null,
}
// Язык и тема — отдельный выбор: готовый набор и цвета их не меняют.
const { theme: _theme, language: _language, ...DEFAULT_LOOK } = DEFAULT_APPEARANCE
export const DEFAULT_UI: UIState = { rail_collapsed: false, evidence_open: true, crash_reports: true, seen_notes: {}, columns: ['score', 'coverage', 'recommendation', 'decision', 'uploaded'] }

// Встроенные фоны рисуются CSS-градиентами: ни одного файла, почти ноль памяти и мгновенная загрузка.
export const WALLPAPERS: { id: string; label: string; css: string }[] = [
  { id: 'graphite', label: tr('Графит'), css: 'radial-gradient(1200px 700px at 85% -10%, #2a3140 0%, transparent 60%), radial-gradient(900px 600px at -10% 110%, #1c2433 0%, transparent 55%), #0d0f12' },
  { id: 'dusk', label: tr('Сумерки'), css: 'radial-gradient(1000px 650px at 80% 0%, #3b2a55 0%, transparent 60%), radial-gradient(900px 700px at 0% 100%, #16324a 0%, transparent 60%), #0e0f16' },
  { id: 'aurora', label: tr('Сияние'), css: 'radial-gradient(900px 500px at 20% 0%, #134e4a 0%, transparent 60%), radial-gradient(900px 600px at 90% 30%, #2b2f6b 0%, transparent 60%), radial-gradient(700px 500px at 50% 110%, #1d3b2a 0%, transparent 60%), #0b0f12' },
  { id: 'dunes', label: tr('Дюны'), css: 'radial-gradient(1100px 600px at 70% 120%, #4a3424 0%, transparent 60%), radial-gradient(900px 500px at 10% -10%, #2c2a3a 0%, transparent 60%), #121013' },
  { id: 'grid', label: tr('Сетка'), css: 'linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px) 0 0/32px 32px, linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px) 0 0/32px 32px, radial-gradient(1000px 600px at 80% 0%, #1f2a3d 0%, transparent 60%), #0d0f12' },
  { id: 'waves', label: tr('Волны'), css: 'repeating-radial-gradient(circle at 100% 100%, rgba(124,140,255,.06) 0 2px, transparent 2px 28px), radial-gradient(900px 600px at 0% 0%, #1b2236 0%, transparent 60%), #0d0f13' },
]

// Те же фоны для светлой темы.
const LIGHT_WALLPAPERS: Record<string, string> = {
  graphite: 'radial-gradient(1200px 700px at 85% -10%, #dfe5f0 0%, transparent 60%), radial-gradient(900px 600px at -10% 110%, #e6eaf2 0%, transparent 55%), #f5f6f8',
  dusk: 'radial-gradient(1000px 650px at 80% 0%, #e6dbf4 0%, transparent 60%), radial-gradient(900px 700px at 0% 100%, #d6e6f2 0%, transparent 60%), #f6f5f9',
  aurora: 'radial-gradient(900px 500px at 20% 0%, #cfeae6 0%, transparent 60%), radial-gradient(900px 600px at 90% 30%, #dcdff6 0%, transparent 60%), radial-gradient(700px 500px at 50% 110%, #d8ecdf 0%, transparent 60%), #f4f8f8',
  dunes: 'radial-gradient(1100px 600px at 70% 120%, #f0dfcd 0%, transparent 60%), radial-gradient(900px 500px at 10% -10%, #e8e4f0 0%, transparent 60%), #f9f6f2',
  grid: 'linear-gradient(rgba(24,26,34,.05) 1px, transparent 1px) 0 0/32px 32px, linear-gradient(90deg, rgba(24,26,34,.05) 1px, transparent 1px) 0 0/32px 32px, radial-gradient(1000px 600px at 80% 0%, #dde6f5 0%, transparent 60%), #f5f6f8',
  waves: 'repeating-radial-gradient(circle at 100% 100%, rgba(70,90,200,.07) 0 2px, transparent 2px 28px), radial-gradient(900px 600px at 0% 0%, #dfe4f5 0%, transparent 60%), #f5f6fa',
}
const wallpaper = (id: string, light: boolean) => (light && LIGHT_WALLPAPERS[id]) || WALLPAPERS.find((w) => w.id === id)?.css

export const SOLID_PRESETS = ['#0E1012', '#101317', '#121826', '#141414', '#17131C', '#0F1715', '#1A1612']
export const GRADIENT_PRESETS: { label: string; colors: string[]; angle: number }[] = [
  { label: tr('Ночь'), colors: ['#141821', '#1d1530'], angle: 135 },
  { label: tr('Глубина'), colors: ['#0b1220', '#13263d', '#0d1a2b'], angle: 160 },
  { label: tr('Лес'), colors: ['#0f1714', '#14281f'], angle: 145 },
  { label: tr('Слива'), colors: ['#1a1222', '#2a1630', '#141018'], angle: 120 },
  { label: tr('Медь'), colors: ['#18120f', '#2b1c14'], angle: 150 },
]
const LIGHT_SOLIDS = ['#F5F6F8', '#F2F2F2', '#ECF1F9', '#F2EFF9', '#EDF5F1', '#FAF4EC', '#FAEFF1']
const LIGHT_GRADIENTS: typeof GRADIENT_PRESETS = [
  { label: tr('Утро'), colors: ['#E9F0FB', '#F4ECF9'], angle: 135 },
  { label: tr('Небо'), colors: ['#EAF4FB', '#DCE9F8', '#EEF3FA'], angle: 160 },
  { label: tr('Лес'), colors: ['#F1F7F3', '#DDEEE4'], angle: 145 },
  { label: tr('Слива'), colors: ['#F5EFFA', '#EBDDF3', '#F7F3FA'], angle: 120 },
  { label: tr('Песок'), colors: ['#FBF6EF', '#F3E5D5'], angle: 150 },
]
export const ACCENTS = ['#4C8DFF', '#7C8CFF', '#6CB4EE', '#3FBF84', '#2EC4B6', '#E3B04B', '#F08A5D', '#EF6B6B', '#C38BFF']

// Готовые наборы: меняют сразу несколько параметров, дальше их можно подстроить.
export const PRESETS: { id: string; label: string; patch: Partial<Appearance> }[] = [
  { id: 'default', label: tr('По умолчанию'), patch: DEFAULT_LOOK },
  { id: 'focus', label: tr('Сосредоточенный'), patch: { bg_mode: 'none', accent: '#4C8DFF', contrast: 'normal' } },
  { id: 'calm', label: tr('Спокойный'), patch: { bg_mode: 'image', bg_image: 'aurora', dim: 60, panel_opacity: 90, accent: '#2EC4B6' } },
  { id: 'evening', label: tr('Вечерний'), patch: { bg_mode: 'gradient', gradient: ['#1a1222', '#2a1630', '#141018'], gradient_angle: 120, dim: 30, panel_opacity: 94, accent: '#C38BFF' } },
  { id: 'readable', label: tr('Лучшая читаемость'), patch: { bg_mode: 'none', contrast: 'high', font_scale: 110, motion: 'reduce' } },
]

// ---------- Применение к странице ----------
const channel = (h: string, i: number) => Number.parseInt(h.slice(i, i + 2), 16)
const hexRgb = (h: string): [number, number, number] => [channel(h, 1), channel(h, 3), channel(h, 5)]
const rgba = (h: string, a: number) => `rgba(${hexRgb(h).join(', ')}, ${a})`
// Относительная яркость по WCAG: по ней выбираем тёмный или светлый текст на кнопках с акцентом.
function luminance(h: string) {
  const linear = (v: number) => { const part = v / 255; return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4 }
  const [r, g, b] = hexRgb(h)
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

const mix = (h: string, other: number, share: number) =>
  `#${hexRgb(h).map((v) => Math.round(v * share + other * (1 - share)).toString(16).padStart(2, '0')).join('')}`
/** Акцент на светлой теме темнее: ссылки и значки этим цветом читаются на белом (не ниже 4,5 : 1). */
export function accentFor(hex: string, light: boolean): string {
  if (!light) return hex
  let share = 1
  while (share > 0.2 && 0.92 / (luminance(mix(hex, 0, share)) + 0.05) < 4.6) share -= 0.04
  return share === 1 ? hex : mix(hex, 0, share)
}
// Свой цвет фона на светлой теме превращается в его светлый оттенок: иначе тёмный текст на нём не прочитать.
const tint = (hex: string, light: boolean) => (light && luminance(hex) < 0.6 ? mix(hex, 255, 0.14) : hex)

// Цвета панелей из styles.css: поверх своего фона они полупрозрачные.
const PANELS = {
  dark: { '--rail': '#171718', '--card': '#232324', '--soft': '#282829', '--bg': '#1C1C1D' },
  light: { '--rail': '#EBEDF1', '--card': '#FFFFFF', '--soft': '#E9EBF0', '--bg': '#F5F6F8' },
} as const

export function backgroundCss(a: Appearance, version: number, light = isLight(a.theme)): string | null {
  if (a.bg_mode === 'color') return tint(a.bg_color, light)
  if (a.bg_mode === 'gradient') return `linear-gradient(${a.gradient_angle}deg, ${a.gradient.map((c) => tint(c, light)).join(', ')})`
  if (a.bg_mode === 'image') {
    if (a.bg_image === 'upload') return version ? `url("${api.backgroundUrl(version)}") center / cover no-repeat, ${light ? '#f5f6f8' : '#0e1012'}` : null
    return wallpaper(a.bg_image, light) ?? null
  }
  return null
}

export function applyAppearance(a: Appearance, version: number) {
  applyTheme(a.theme)
  paint(a, version)
}

function paint(a: Appearance, version: number) {
  const light = isLight(a.theme)
  const root = document.documentElement
  const set = (k: string, v: string) => root.style.setProperty(k, v)
  const bg = backgroundCss(a, version, light)
  const accent = accentFor(a.accent, light)
  const op = a.panel_opacity / 100
  set('--accent', accent)
  set('--on-accent', luminance(accent) > 0.35 ? '#0B0E1A' : '#FFFFFF')
  set('--fs', String(a.font_scale / 100))
  // Плотность интерфейса больше не настраивается: одна, обычная (поле density в настройках оставлено для совместимости).
  set('--dens', '1')
  set('--dim', String(a.dim / 100))
  root.classList.toggle('has-bg', Boolean(bg))
  root.classList.toggle('bg-blur', Boolean(bg) && a.blur && op < 1)
  root.classList.toggle('reduce-motion', a.motion === 'reduce')
  root.classList.toggle('hi-contrast', a.contrast === 'high')
  for (const [k, hex] of Object.entries(PANELS[light ? 'light' : 'dark'])) {
    if (bg && k !== '--bg') set(k, rgba(hex, op))
    else root.style.removeProperty(k)
  }
  if (bg) set('--app-bg', bg); else root.style.removeProperty('--app-bg')
}

/** Язык из учётной записи. true — он другой, страница сейчас загрузится заново. */
function syncLanguage(p: Prefs): boolean {
  const lang = p.appearance.language
  if (lang === LANG) return false
  // Язык только что выбрали на экране входа или в учётной записи его ещё не было — запоминаем этот.
  if (!lang || sessionStorage.getItem(PICKED)) {
    sessionStorage.removeItem(PICKED)
    if (!lang && LANG === 'ru') return false
    p.appearance = { ...p.appearance, language: LANG }
    api.savePrefs({ appearance: p.appearance, ui: p.ui }).catch(noop)
    return false
  }
  switchLang(lang)
  return true
}

/** Настольной программе: язык значка в трее и сообщений, тема стартовой страницы. */
async function shareLook(a: Appearance) {
  if (!isDesktop()) return
  await desktopCommand('look', { language: a.language ?? LANG, theme: a.theme })
}

// ---------- Контекст настроек ----------
// appearance — то, что видно сейчас (вместе с черновиком из настроек), saved — то, что сохранено на сервере.
type PrefsApi = {
  prefs: Prefs
  ready: boolean // настройки пришли с сервера (или их не удалось получить)
  saved: Appearance
  setAppearance: (patch: Partial<Appearance>) => void
  saveAppearance: () => Promise<void>
  resetAppearance: () => void
  setUI: (patch: Partial<UIState>) => void
  saveUI: (patch: Partial<UIState>) => Promise<void>
  replace: (p: Prefs) => void
}
const Ctx = createContext<PrefsApi | null>(null)
export function usePrefs(): PrefsApi {
  const prefs = useContext(Ctx)
  if (!prefs) throw new Error('usePrefs is used outside PrefsProvider')
  return prefs
}

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>({ appearance: DEFAULT_APPEARANCE, ui: DEFAULT_UI, background_version: 0 })
  const [saved, setSaved] = useState<Appearance>(DEFAULT_APPEARANCE)
  const savedRef = useRef(saved)
  savedRef.current = saved
  const loaded = useRef(false)
  const [ready, setReady] = useState(false)
  const timer = useRef(0)
  useEffect(() => {
    api.prefs().then((p) => {
      loaded.current = true
      if (syncLanguage(p)) return
      rememberTheme(p.appearance.theme)
      setPrefs(p); setSaved(p.appearance)
      inBackground(shareLook(p.appearance))
    })
      .catch(() => { loaded.current = true }).finally(() => setReady(true))
  }, [])
  useEffect(() => {
    applyAppearance(prefs.appearance, prefs.background_version)
    return onThemeChange(() => paint(prefs.appearance, prefs.background_version))
  }, [prefs.appearance, prefs.background_version])

  const setAppearance = useCallback((patch: Partial<Appearance>) =>
    setPrefs((p) => ({ ...p, appearance: { ...p.appearance, ...patch } })), [])
  const resetAppearance = useCallback(() => setPrefs((p) => ({ ...p, appearance: savedRef.current })), [])
  const saveAppearance = async () => {
    window.clearTimeout(timer.current) // ui уходит этим же запросом
    const next = prefs.appearance
    await api.savePrefs({ appearance: next, ui: prefs.ui })
    setSaved(next)
    rememberTheme(next.theme)
    await shareLook(next)
    if (next.language && next.language !== LANG) switchLang(next.language)
  }
  // Состояние интерфейса (свёрнутое меню, столбцы) сохраняется само, с задержкой; черновик внешнего вида с ним не уходит.
  const setUI = useCallback((patch: Partial<UIState>) => setPrefs((p) => {
    const next = { ...p, ui: { ...p.ui, ...patch } }
    if (loaded.current) {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => { api.savePrefs({ appearance: savedRef.current, ui: next.ui }).catch(noop) }, 500)
    }
    return next
  }), [])
  // То же для настроек с плашкой «Сохранить»: сразу и с ошибкой, если не сохранилось.
  const saveUI = async (patch: Partial<UIState>) => {
    window.clearTimeout(timer.current)
    const ui = { ...prefs.ui, ...patch }
    await api.savePrefs({ appearance: savedRef.current, ui })
    setPrefs((p) => ({ ...p, ui: { ...p.ui, ...patch } }))
  }
  // Картинку фона сервер применяет сразу; остальной черновик при этом остаётся.
  const replace = useCallback((p: Prefs) => {
    setSaved(p.appearance)
    setPrefs((cur) => ({
      ...cur, background_version: p.background_version,
      appearance: p.background_version > 0 || cur.appearance.bg_image === 'upload'
        ? { ...cur.appearance, bg_mode: p.appearance.bg_mode, bg_image: p.appearance.bg_image } : cur.appearance,
    }))
  }, [])
  return <Ctx.Provider value={{ prefs, ready, saved, setAppearance, saveAppearance, resetAppearance, setUI, saveUI, replace }}>{children}</Ctx.Provider>
}

// Слой фона позади окна. Отдельный элемент: картинка не перерисовывается при прокрутке.
export function Backdrop() {
  return <div className="app-bg" aria-hidden="true" />
}

// ---------- Раздел настроек «Внешний вид» ----------
export function AppearanceSettings() {
  const { prefs, saved, setAppearance, saveAppearance, resetAppearance, replace } = usePrefs()
  const look = prefs.appearance
  const dirty = (Object.keys(look) as (keyof Appearance)[]).some((k) => JSON.stringify(look[k]) !== JSON.stringify(saved[k]))
  useUnsaved(dirty, saveAppearance, resetAppearance)
  // Раздел закрыли в обход плашки (например, сеанс истёк) — несохранённый вид не оставляем.
  useEffect(() => resetAppearance, [resetAppearance])
  const stops = useRowKeys(look.gradient.length)
  const toast = useToast()
  const confirm = useConfirm()
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const upload = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 15 * 1024 * 1024) { toast(tr('Картинка больше 15 МБ. Выберите файл поменьше.'), 'error'); return }
    setBusy(true)
    try { replace(await api.uploadBackground(f)); toast(tr('Фон обновлён')) } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(false) }
  }
  const removeUpload = async () => {
    if (!await confirm({ title: tr('Удалить свою картинку?'), text: tr('Фон вернётся к встроенному. Картинку можно загрузить снова.'), ok: tr('Удалить'), danger: true })) return
    try { replace(await api.deleteBackground()) } catch (e) { toast((e as Error).message, 'error') }
  }
  const preview: CSSProperties = { background: backgroundCss(look, prefs.background_version) ?? 'var(--bg)' }

  const light = isLight(look.theme)
  // На светлой теме фон под текстом не темнеет, а светлеет.
  const dimLabel = light ? tr('Осветление фона') : tr('Затемнение фона')

  const modes = [['none', tr('Без фона')], ['image', tr('Изображение')], ['color', tr('Цвет')], ['gradient', tr('Градиент')]] as const

  return (
    <div className="appearance">

      <SetGroup title={tr('Тема и язык')}>
        <SetRow anchor="theme" title={tr('Тема')} info={HELP.theme}>
          <ThemePicker value={look.theme} onChange={(theme) => setAppearance({ theme })} />
        </SetRow>
        <SetRow anchor="language" title={tr('Язык')} info={HELP.language}>
          <select aria-label={tr('Язык')} value={look.language ?? LANG} onChange={(e) => setAppearance({ language: e.target.value as Lang === LANG ? saved.language : e.target.value as Lang })}>
            {LANGS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </SetRow>
      </SetGroup>

      <SetGroup title={tr('Оформление')}>
        <SetRow anchor="preset" title={tr('Готовый набор')} info={HELP.preset} stack>
          <div className="chips-row">
            {PRESETS.map((p) => <button key={p.id} className="btn sm" onClick={() => setAppearance(p.patch)}>{p.label}</button>)}
          </div>
        </SetRow>
        <SetRow anchor="accent" title={tr('Цвет акцента')} info={HELP.accent}>
          <div className="swatches">{ACCENTS.map((c) => <Swatch key={c} color={c} shown={accentFor(c, light)} on={look.accent.toLowerCase() === c.toLowerCase()} onPick={() => setAppearance({ accent: c })} />)}</div>
          <ColorField label={tr('Свой цвет')} value={look.accent} onChange={(v) => setAppearance({ accent: v })} />
        </SetRow>
      </SetGroup>

      <SetGroup title={tr('Фон')}>
        <SetRow anchor="background" title={tr('Фон рабочего места')} info={HELP.background}>
          <div className="segmented" role="radiogroup" aria-label={tr('Тип фона')}>
            {modes.map(([m, l]) => (
              <button key={m} role="radio" aria-checked={look.bg_mode === m} className={look.bg_mode === m ? 'on' : ''}
                onClick={() => setAppearance({ bg_mode: m })}>{l}</button>
            ))}
          </div>
        </SetRow>

        {look.bg_mode === 'image' && <SetRow title={tr('Изображение')} hint={tr('JPG, PNG или WebP до 15 МБ.')} stack>
          <div className="swatches wall">
            {WALLPAPERS.map((w) => (
              <button key={w.id} className={look.bg_image === w.id ? 'wall-tile on' : 'wall-tile'} aria-pressed={look.bg_image === w.id}
                style={{ background: wallpaper(w.id, light) }} onClick={() => setAppearance({ bg_image: w.id })}><span>{w.label}</span></button>
            ))}
            {prefs.background_version > 0 && (
              <button className={look.bg_image === 'upload' ? 'wall-tile on' : 'wall-tile'} aria-pressed={look.bg_image === 'upload'}
                style={{ background: `url("${api.backgroundUrl(prefs.background_version)}") center / cover` }}
                onClick={() => setAppearance({ bg_image: 'upload' })}><span>{tr('Своя картинка')}</span></button>
            )}
          </div>
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => file.current?.click()}>{busy ? tr('Загружаю…') : prefs.background_version ? tr('Заменить свою картинку') : tr('Загрузить свою картинку')}</button>
            {prefs.background_version > 0 && <button className="btn ghost sm danger-text" onClick={removeUpload}>{tr('Удалить свою картинку')}</button>}
          </div>
          <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { inBackground(upload(e.target.files?.[0])); e.target.value = '' }} />
        </SetRow>}

        {look.bg_mode === 'color' && <SetRow title={tr('Цвет фона')}>
          <div className="swatches">{(light ? LIGHT_SOLIDS : SOLID_PRESETS).map((c) => <Swatch key={c} color={c} on={look.bg_color.toLowerCase() === c.toLowerCase()} onPick={() => setAppearance({ bg_color: c })} />)}</div>
          <ColorField label={tr('Свой цвет')} value={look.bg_color} onChange={(v) => setAppearance({ bg_color: v })} />
        </SetRow>}

        {look.bg_mode === 'gradient' && <>
          <SetRow title={tr('Готовые градиенты')}>
            <div className="swatches">
              {(light ? LIGHT_GRADIENTS : GRADIENT_PRESETS).map((g) => (
                <button key={g.label} className="grad-tile" title={g.label} aria-label={tr`Градиент «${g.label}»`}
                  style={{ background: `linear-gradient(${g.angle}deg, ${g.colors.join(', ')})` }}
                  onClick={() => setAppearance({ gradient: g.colors, gradient_angle: g.angle })} />
              ))}
            </div>
          </SetRow>
          <SetRow title={tr('Цвета градиента')} stack>
            <div className="row">
              {look.gradient.map((c, i) => (
                <span key={stops.keys[i]} className="row" style={{ gap: 4 }}>
                  <ColorField label={tr`Цвет ${i + 1}`} value={c} onChange={(v) => setAppearance({ gradient: look.gradient.map((x, j) => (j === i ? v : x)) })} />
                  {look.gradient.length > 2 && <button className="btn ghost sm" aria-label={tr`Убрать цвет ${i + 1}`} onClick={() => { stops.drop(i); setAppearance({ gradient: look.gradient.filter((_, j) => j !== i) }) }}>×</button>}
                </span>
              ))}
              {look.gradient.length < 4 && <button className="btn sm" onClick={() => setAppearance({ gradient: [...look.gradient, look.gradient.at(-1) ?? look.accent] })}>{tr('Добавить цвет')}</button>}
            </div>
          </SetRow>
          <SetRow title={tr('Угол градиента')}>
            <Slider label={tr('Угол')} value={look.gradient_angle} min={0} max={360} step={5} unit="°" onChange={(v) => setAppearance({ gradient_angle: v })} />
          </SetRow>
        </>}

        <SetRow title={tr('Предпросмотр')} stack>
          <BackdropPreview look={look} background={preview} />
        </SetRow>
      </SetGroup>

      {look.bg_mode !== 'none' && <SetGroup title={tr('Читаемость поверх фона')}>
        <SetRow anchor="dim" title={dimLabel} info={HELP.dim}>
          <Slider label={dimLabel} value={look.dim} min={0} max={90} step={5} unit="%" onChange={(v) => setAppearance({ dim: v })} />
        </SetRow>
        <SetRow anchor="opacity" title={tr('Непрозрачность панелей')} info={HELP.panelOpacity}>
          <Slider label={tr('Непрозрачность панелей')} value={look.panel_opacity} min={60} max={100} step={2} unit="%" onChange={(v) => setAppearance({ panel_opacity: v })} />
        </SetRow>
        <SetRow anchor="blur" title={tr('Размывать фон под меню и верхней панелью')} info={HELP.blur}>
          <Toggle label={tr('Размывать фон под меню и верхней панелью')} checked={look.blur} onChange={(v) => setAppearance({ blur: v })} />
        </SetRow>
      </SetGroup>}

      <SetGroup title={tr('Текст и движение')}>
        <SetRow anchor="font" title={tr('Размер шрифта')}>
          <div className="segmented" role="radiogroup" aria-label={tr('Размер шрифта')}>
            {[90, 100, 110, 120].map((n) => (
              <button key={n} role="radio" aria-checked={look.font_scale === n} className={look.font_scale === n ? 'on' : ''} onClick={() => setAppearance({ font_scale: n })}>{n}%</button>
            ))}
          </div>
        </SetRow>
        <SetRow anchor="contrast" title={tr('Повышенный контраст')} info={HELP.contrast}>
          <Toggle label={tr('Повышенный контраст текста и границ')} checked={look.contrast === 'high'} onChange={(v) => setAppearance({ contrast: v ? 'high' : 'normal' })} />
        </SetRow>
        <SetRow anchor="motion" title={tr('Без анимаций')} info={HELP.motion}>
          <Toggle label={tr('Без анимаций')} checked={look.motion === 'reduce'} onChange={(v) => setAppearance({ motion: v ? 'reduce' : 'system' })} />
        </SetRow>
      </SetGroup>

      <SetGroup title={tr('Сброс')}>
        <SetRow anchor="look-reset" title={tr('Сбросить внешний вид')} hint={tr('Всё на этой странице, кроме темы и языка, вернётся к исходному виду.')}>
          <button className="btn" onClick={() => setAppearance({ ...DEFAULT_LOOK, theme: 'dark' })}>{tr('Вернуть по умолчанию')}</button>
        </SetRow>
      </SetGroup>
    </div>
  )
}

function Swatch({ color, shown = color, on, onPick }: { color: string; shown?: string; on: boolean; onPick: () => void }) {
  return <button className={on ? 'swatch on' : 'swatch'} style={{ background: shown }} aria-label={tr`Цвет ${color}`} aria-pressed={on} title={color} onClick={onPick} />
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = (v: string) => { if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase()) }
  return (
    <span className="color-field">
      <input type="color" aria-label={tr`${label}: палитра`} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} />
      <input type="text" aria-label={`${label}: HEX`} value={text} maxLength={7} spellCheck={false}
        onChange={(e) => { setText(e.target.value); commit(e.target.value) }} onBlur={() => setText(value)} />
    </span>
  )
}

function Slider({ label, value, min, max, step, unit, onChange }: {
  label: string; value: number; min: number; max: number; step: number; unit: string; onChange: (v: number) => void
}) {
  return (
    <label className="slider">
      <span className="sr-only">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="slider-v">{value}{unit}</span>
    </label>
  )
}

// ---------- Тема: три плитки с маленьким окном программы ----------
const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: 'light', label: tr('Светлая') }, { id: 'dark', label: tr('Тёмная') }, { id: 'system', label: tr('Как в системе') },
]
const TILE = {
  light: { frame: '#E1E4EB', page: '#FFFFFF', chip: '#C9CEDA', ink: '#4F525C' },
  dark: { frame: '#3D3D3F', page: '#1C1C1D', chip: '#5A5A5E', ink: '#EDEDED' },
}

/** Окно программы в цветах темы: полоса заголовка с кнопкой, левая панель и строки. */
function MiniWindow({ theme }: { theme: keyof typeof TILE }) {
  const colors = TILE[theme]
  return (
    <>
      <rect width="56" height="56" fill={colors.frame} />
      <path d="M10 20h46v36H10z" fill={colors.page} />
      <rect x="10" y="7" width="17" height="8" rx="3" fill={colors.chip} />
      <path d="M34 11h6M37 8v6" stroke={colors.ink} strokeWidth="1.6" strokeLinecap="round" />
      <path d="M17 29h12M17 36h24M17 43h18" stroke={colors.chip} strokeWidth="3" strokeLinecap="round" />
    </>
  )
}

function ThemePicker({ value, onChange }: { value: ThemeChoice; onChange: (v: ThemeChoice) => void }) {
  const id = useId()
  const move = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = THEMES[(THEMES.findIndex((x) => x.id === value) + step + THEMES.length) % THEMES.length]?.id
    if (!next) return
    onChange(next)
    e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-theme-id=${next}]`)?.focus()
  }
  return (
    <div className="theme-pick" role="radiogroup" aria-label={tr('Тема')}>
      {THEMES.map((th) => (
        <button key={th.id} type="button" role="radio" data-theme-id={th.id} aria-checked={value === th.id} tabIndex={value === th.id ? 0 : -1}
          className={value === th.id ? 'theme-tile on' : 'theme-tile'} onClick={() => onChange(th.id)} onKeyDown={move}>
          <svg viewBox="0 0 56 56" aria-hidden="true">
            <MiniWindow theme={th.id === 'dark' ? 'dark' : 'light'} />
            {th.id === 'system' && <>
              <clipPath id={id}><path d="M56 0v56H0z" /></clipPath>
              <g clipPath={`url(#${id})`}><MiniWindow theme="dark" /></g>
            </>}
          </svg>
          <span>{th.label}</span>
        </button>
      ))}
    </div>
  )
}

function BackdropPreview({ look, background }: { look: Appearance; background: CSSProperties }) {
  return (
    <div className="bg-preview" style={background} aria-hidden="true">
      <div className="bg-preview-dim" style={{ opacity: look.bg_mode === 'none' ? 0 : look.dim / 100 }} />
      <div className="bg-preview-panel" style={{ opacity: look.panel_opacity / 100 }}><b>{tr('Панель')}</b><span>{tr('Так читается текст поверх фона')}</span></div>
    </div>
  )
}

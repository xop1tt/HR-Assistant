import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties } from 'react'
import { api } from '../api'
import type { Appearance, Prefs, UIState } from '../types'
import { useConfirm, useToast } from './Overlay'

// ---------- Значения по умолчанию и встроенные варианты ----------
export const DEFAULT_APPEARANCE: Appearance = {
  bg_mode: 'none', bg_image: 'graphite', bg_color: '#101317', gradient: ['#141821', '#1d1530'], gradient_angle: 135,
  dim: 55, panel_opacity: 92, blur: false, accent: '#7C8CFF', density: 'normal', font_scale: 100, motion: 'system', contrast: 'normal',
}
export const DEFAULT_UI: UIState = { rail_collapsed: false, evidence_open: true, columns: ['score', 'coverage', 'recommendation', 'decision', 'uploaded'] }

// Встроенные фоны рисуются CSS-градиентами: ни одного файла, почти ноль памяти и мгновенная загрузка.
export const WALLPAPERS: { id: string; label: string; css: string }[] = [
  { id: 'graphite', label: 'Графит', css: 'radial-gradient(1200px 700px at 85% -10%, #2a3140 0%, transparent 60%), radial-gradient(900px 600px at -10% 110%, #1c2433 0%, transparent 55%), #0d0f12' },
  { id: 'dusk', label: 'Сумерки', css: 'radial-gradient(1000px 650px at 80% 0%, #3b2a55 0%, transparent 60%), radial-gradient(900px 700px at 0% 100%, #16324a 0%, transparent 60%), #0e0f16' },
  { id: 'aurora', label: 'Сияние', css: 'radial-gradient(900px 500px at 20% 0%, #134e4a 0%, transparent 60%), radial-gradient(900px 600px at 90% 30%, #2b2f6b 0%, transparent 60%), radial-gradient(700px 500px at 50% 110%, #1d3b2a 0%, transparent 60%), #0b0f12' },
  { id: 'dunes', label: 'Дюны', css: 'radial-gradient(1100px 600px at 70% 120%, #4a3424 0%, transparent 60%), radial-gradient(900px 500px at 10% -10%, #2c2a3a 0%, transparent 60%), #121013' },
  { id: 'grid', label: 'Сетка', css: 'linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px) 0 0/32px 32px, linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px) 0 0/32px 32px, radial-gradient(1000px 600px at 80% 0%, #1f2a3d 0%, transparent 60%), #0d0f12' },
  { id: 'waves', label: 'Волны', css: 'repeating-radial-gradient(circle at 100% 100%, rgba(124,140,255,.06) 0 2px, transparent 2px 28px), radial-gradient(900px 600px at 0% 0%, #1b2236 0%, transparent 60%), #0d0f13' },
]

export const SOLID_PRESETS = ['#0E1012', '#101317', '#121826', '#141414', '#17131C', '#0F1715', '#1A1612']
export const GRADIENT_PRESETS: { label: string; colors: string[]; angle: number }[] = [
  { label: 'Ночь', colors: ['#141821', '#1d1530'], angle: 135 },
  { label: 'Глубина', colors: ['#0b1220', '#13263d', '#0d1a2b'], angle: 160 },
  { label: 'Лес', colors: ['#0f1714', '#14281f'], angle: 145 },
  { label: 'Слива', colors: ['#1a1222', '#2a1630', '#141018'], angle: 120 },
  { label: 'Медь', colors: ['#18120f', '#2b1c14'], angle: 150 },
]
export const ACCENTS = ['#7C8CFF', '#6CB4EE', '#3FBF84', '#2EC4B6', '#E3B04B', '#F08A5D', '#EF6B6B', '#C38BFF']

// Готовые наборы: меняют сразу несколько параметров, дальше их можно подстроить.
export const PRESETS: { id: string; label: string; patch: Partial<Appearance> }[] = [
  { id: 'default', label: 'По умолчанию', patch: DEFAULT_APPEARANCE },
  { id: 'focus', label: 'Сосредоточенный', patch: { bg_mode: 'none', density: 'compact', accent: '#7C8CFF', contrast: 'normal' } },
  { id: 'calm', label: 'Спокойный', patch: { bg_mode: 'image', bg_image: 'aurora', dim: 60, panel_opacity: 90, accent: '#2EC4B6', density: 'normal' } },
  { id: 'evening', label: 'Вечерний', patch: { bg_mode: 'gradient', gradient: ['#1a1222', '#2a1630', '#141018'], gradient_angle: 120, dim: 30, panel_opacity: 94, accent: '#C38BFF' } },
  { id: 'readable', label: 'Лучшая читаемость', patch: { bg_mode: 'none', contrast: 'high', font_scale: 110, density: 'comfortable', motion: 'reduce' } },
]

// ---------- Применение к странице ----------
const hexRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const rgba = (h: string, a: number) => `rgba(${hexRgb(h).join(', ')}, ${a})`
// Относительная яркость по WCAG: по ней выбираем тёмный или светлый текст на кнопках с акцентом.
function luminance(h: string) {
  const [r, g, b] = hexRgb(h).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const PANELS = { '--rail': '#121417', '--card': '#171A1E', '--soft': '#1C2025', '--bg': '#0E1012' } as const

export function backgroundCss(a: Appearance, version: number): string | null {
  if (a.bg_mode === 'color') return a.bg_color
  if (a.bg_mode === 'gradient') return `linear-gradient(${a.gradient_angle}deg, ${a.gradient.join(', ')})`
  if (a.bg_mode === 'image') {
    if (a.bg_image === 'upload') return version ? `url("${api.backgroundUrl(version)}") center / cover no-repeat, #0e1012` : null
    return WALLPAPERS.find((w) => w.id === a.bg_image)?.css ?? null
  }
  return null
}

export function applyAppearance(a: Appearance, version: number) {
  const root = document.documentElement
  const set = (k: string, v: string) => root.style.setProperty(k, v)
  const bg = backgroundCss(a, version)
  const op = a.panel_opacity / 100
  set('--accent', a.accent)
  set('--on-accent', luminance(a.accent) > 0.35 ? '#0B0E1A' : '#FFFFFF')
  set('--fs', String(a.font_scale / 100))
  set('--dens', a.density === 'compact' ? '0.84' : a.density === 'comfortable' ? '1.14' : '1')
  set('--dim', String(a.dim / 100))
  root.classList.toggle('has-bg', !!bg)
  root.classList.toggle('bg-blur', !!bg && a.blur && op < 1)
  root.classList.toggle('reduce-motion', a.motion === 'reduce')
  root.classList.toggle('hi-contrast', a.contrast === 'high')
  for (const [k, hex] of Object.entries(PANELS)) {
    if (bg && k !== '--bg') set(k, rgba(hex, op))
    else root.style.removeProperty(k)
  }
  if (bg) set('--app-bg', bg); else root.style.removeProperty('--app-bg')
}

// ---------- Контекст настроек ----------
type PrefsApi = {
  prefs: Prefs
  setAppearance: (patch: Partial<Appearance>) => void
  setUI: (patch: Partial<UIState>) => void
  replace: (p: Prefs) => void
}
const Ctx = createContext<PrefsApi | null>(null)
export const usePrefs = () => useContext(Ctx)!

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>({ appearance: DEFAULT_APPEARANCE, ui: DEFAULT_UI, background_version: 0 })
  const loaded = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    api.prefs().then((p) => { loaded.current = true; setPrefs(p) }).catch(() => { loaded.current = true })
  }, [])
  useEffect(() => { applyAppearance(prefs.appearance, prefs.background_version) }, [prefs.appearance, prefs.background_version])

  // Сохраняем с задержкой: ползунок двигают плавно, на сервер уходит одно итоговое значение.
  const save = useCallback((p: Prefs) => {
    if (!loaded.current) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => { api.savePrefs({ appearance: p.appearance, ui: p.ui }).catch(() => {}) }, 500)
  }, [])
  const setAppearance = useCallback((patch: Partial<Appearance>) => setPrefs((p) => {
    const next = { ...p, appearance: { ...p.appearance, ...patch } }
    save(next); return next
  }), [save])
  const setUI = useCallback((patch: Partial<UIState>) => setPrefs((p) => {
    const next = { ...p, ui: { ...p.ui, ...patch } }
    save(next); return next
  }), [save])
  return <Ctx.Provider value={{ prefs, setAppearance, setUI, replace: setPrefs }}>{children}</Ctx.Provider>
}

// Слой фона позади окна. Отдельный элемент: картинка не перерисовывается при прокрутке.
export function Backdrop() {
  return <div className="app-bg" aria-hidden="true" />
}

// ---------- Раздел настроек «Внешний вид» ----------
export function AppearanceSettings() {
  const { prefs, setAppearance, replace } = usePrefs()
  const a = prefs.appearance
  const toast = useToast()
  const confirm = useConfirm()
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const upload = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 15 * 1024 * 1024) { toast('Картинка больше 15 МБ. Выберите файл поменьше.', 'error'); return }
    setBusy(true)
    try { replace(await api.uploadBackground(f)); toast('Фон обновлён') } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(false) }
  }
  const removeUpload = async () => {
    if (!await confirm({ title: 'Удалить свою картинку?', text: 'Фон вернётся к встроенному. Картинку можно загрузить снова.', ok: 'Удалить', danger: true })) return
    try { replace(await api.deleteBackground()) } catch (e) { toast((e as Error).message, 'error') }
  }
  const reset = async () => {
    if (!await confirm({ title: 'Сбросить внешний вид?', text: 'Вернутся тема, цвет акцента, плотность и размер шрифта по умолчанию. Своя картинка останется в списке фонов.', ok: 'Сбросить' })) return
    setAppearance(DEFAULT_APPEARANCE)
  }
  const preview: CSSProperties = { background: backgroundCss(a, prefs.background_version) ?? 'var(--bg)' }

  return (
    <div className="stack appearance">
      <p className="muted" style={{ margin: 0 }}>Настройки сохраняются в вашей учётной записи и применяются сразу. Другие сотрудники их не видят.</p>

      <section className="set-block">
        <div className="set-head"><h2>Готовые наборы</h2></div>
        <div className="chips-row">
          {PRESETS.map((p) => <button key={p.id} className="btn sm" onClick={() => setAppearance(p.patch)}>{p.label}</button>)}
        </div>
      </section>

      <section className="set-block">
        <div className="set-head"><h2>Фон</h2><span className="muted small">Как выглядит пространство за панелями</span></div>
        <div className="segmented" role="radiogroup" aria-label="Тип фона">
          {([['none', 'Без фона'], ['image', 'Изображение'], ['color', 'Цвет'], ['gradient', 'Градиент']] as const).map(([m, l]) => (
            <button key={m} role="radio" aria-checked={a.bg_mode === m} className={a.bg_mode === m ? 'on' : ''}
              onClick={() => setAppearance({ bg_mode: m })}>{l}</button>
          ))}
        </div>

        {a.bg_mode === 'image' && <div className="stack-s">
          <div className="swatches wall">
            {WALLPAPERS.map((w) => (
              <button key={w.id} className={a.bg_image === w.id ? 'wall-tile on' : 'wall-tile'} aria-pressed={a.bg_image === w.id}
                style={{ background: w.css }} onClick={() => setAppearance({ bg_image: w.id })}><span>{w.label}</span></button>
            ))}
            {prefs.background_version > 0 && (
              <button className={a.bg_image === 'upload' ? 'wall-tile on' : 'wall-tile'} aria-pressed={a.bg_image === 'upload'}
                style={{ background: `url("${api.backgroundUrl(prefs.background_version)}") center / cover` }}
                onClick={() => setAppearance({ bg_image: 'upload' })}><span>Своя картинка</span></button>
            )}
          </div>
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => file.current?.click()}>{busy ? 'Загружаю…' : prefs.background_version ? 'Заменить свою картинку' : 'Загрузить свою картинку'}</button>
            {prefs.background_version > 0 && <button className="btn ghost sm danger-text" onClick={removeUpload}>Удалить свою картинку</button>}
            <span className="muted small">JPG, PNG или WebP до 15 МБ. Картинка уменьшается до 2560 px и сохраняется без метаданных.</span>
          </div>
          <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
        </div>}

        {a.bg_mode === 'color' && <div className="row">
          <div className="swatches">{SOLID_PRESETS.map((c) => <Swatch key={c} color={c} on={a.bg_color.toLowerCase() === c.toLowerCase()} onPick={() => setAppearance({ bg_color: c })} />)}</div>
          <ColorField label="Свой цвет" value={a.bg_color} onChange={(v) => setAppearance({ bg_color: v })} />
        </div>}

        {a.bg_mode === 'gradient' && <div className="stack-s">
          <div className="swatches">
            {GRADIENT_PRESETS.map((g) => (
              <button key={g.label} className="grad-tile" title={g.label} aria-label={`Градиент «${g.label}»`}
                style={{ background: `linear-gradient(${g.angle}deg, ${g.colors.join(', ')})` }}
                onClick={() => setAppearance({ gradient: g.colors, gradient_angle: g.angle })} />
            ))}
          </div>
          <div className="row">
            {a.gradient.map((c, i) => (
              <span key={i} className="row" style={{ gap: 4 }}>
                <ColorField label={`Цвет ${i + 1}`} value={c} onChange={(v) => setAppearance({ gradient: a.gradient.map((x, j) => (j === i ? v : x)) })} />
                {a.gradient.length > 2 && <button className="btn ghost sm" aria-label={`Убрать цвет ${i + 1}`} onClick={() => setAppearance({ gradient: a.gradient.filter((_, j) => j !== i) })}>×</button>}
              </span>
            ))}
            {a.gradient.length < 4 && <button className="btn sm" onClick={() => setAppearance({ gradient: [...a.gradient, a.gradient[a.gradient.length - 1]] })}>Добавить цвет</button>}
          </div>
          <Slider label="Угол" value={a.gradient_angle} min={0} max={360} step={5} unit="°" onChange={(v) => setAppearance({ gradient_angle: v })} />
        </div>}

        <div className="bg-preview" style={preview} aria-hidden="true">
          <div className="bg-preview-dim" style={{ opacity: a.bg_mode === 'none' ? 0 : a.dim / 100 }} />
          <div className="bg-preview-panel" style={{ opacity: a.panel_opacity / 100 }}><b>Панель</b><span>Так читается текст поверх фона</span></div>
        </div>
      </section>

      {a.bg_mode !== 'none' && <section className="set-block">
        <div className="set-head"><h2>Читаемость поверх фона</h2></div>
        <Slider label="Затемнение фона" value={a.dim} min={0} max={90} step={5} unit="%" onChange={(v) => setAppearance({ dim: v })} />
        <Slider label="Непрозрачность панелей" value={a.panel_opacity} min={60} max={100} step={2} unit="%" onChange={(v) => setAppearance({ panel_opacity: v })} />
        <label className="switch"><input type="checkbox" checked={a.blur} onChange={(e) => setAppearance({ blur: e.target.checked })} />
          Размывать фон под меню и верхней панелью<span className="muted small"> · на слабых компьютерах лучше выключить</span></label>
      </section>}

      <section className="set-block">
        <div className="set-head"><h2>Цвет акцента</h2><span className="muted small">Кнопки, выбранные пункты, ссылки</span></div>
        <div className="row">
          <div className="swatches">{ACCENTS.map((c) => <Swatch key={c} color={c} on={a.accent.toLowerCase() === c.toLowerCase()} onPick={() => setAppearance({ accent: c })} />)}</div>
          <ColorField label="Свой цвет" value={a.accent} onChange={(v) => setAppearance({ accent: v })} />
        </div>
      </section>

      <section className="set-block">
        <div className="set-head"><h2>Текст и плотность</h2></div>
        <div className="row" style={{ gap: 24, alignItems: 'flex-start' }}>
          <div className="stack-s">
            <span className="muted small">Плотность интерфейса</span>
            <div className="segmented" role="radiogroup" aria-label="Плотность">
              {([['compact', 'Компактно'], ['normal', 'Обычно'], ['comfortable', 'Свободно']] as const).map(([d, l]) => (
                <button key={d} role="radio" aria-checked={a.density === d} className={a.density === d ? 'on' : ''} onClick={() => setAppearance({ density: d })}>{l}</button>
              ))}
            </div>
          </div>
          <div className="stack-s">
            <span className="muted small">Размер шрифта</span>
            <div className="segmented" role="radiogroup" aria-label="Размер шрифта">
              {[90, 100, 110, 120].map((n) => (
                <button key={n} role="radio" aria-checked={a.font_scale === n} className={a.font_scale === n ? 'on' : ''} onClick={() => setAppearance({ font_scale: n })}>{n}%</button>
              ))}
            </div>
          </div>
        </div>
        <label className="switch"><input type="checkbox" checked={a.contrast === 'high'} onChange={(e) => setAppearance({ contrast: e.target.checked ? 'high' : 'normal' })} />Повышенный контраст текста и границ</label>
        <label className="switch"><input type="checkbox" checked={a.motion === 'reduce'} onChange={(e) => setAppearance({ motion: e.target.checked ? 'reduce' : 'system' })} />Без анимаций
          <span className="muted small"> · если выключено, программа следует настройке системы</span></label>
      </section>

      <div><button className="btn" onClick={reset}>Сбросить внешний вид</button></div>
    </div>
  )
}

function Swatch({ color, on, onPick }: { color: string; on: boolean; onPick: () => void }) {
  return <button className={on ? 'swatch on' : 'swatch'} style={{ background: color }} aria-label={`Цвет ${color}`} aria-pressed={on} title={color} onClick={onPick} />
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = (v: string) => { if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase()) }
  return (
    <span className="color-field">
      <input type="color" aria-label={`${label}: палитра`} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} />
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
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="slider-v">{value}{unit}</span>
    </label>
  )
}

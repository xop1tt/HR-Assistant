import type { Kind, RequirementIn } from '../types'
import { KIND_LABEL, plural } from '../ui'

// Основные требования (опыт, языки, образование) заполняются полями, а в вакансию
// попадают обычными строками-требованиями. Так анализ, веса и матрица работают с ними
// как с любыми другими, а при редактировании строки нашего вида снова раскладываются по полям.

interface Meta { kind: Kind; weight: number }
export interface Experience extends Meta { years: number; area: string }
export interface Language extends Meta { name: string; level: string }
export interface Education extends Meta { level: string; field: string }
export interface RequirementDraft {
  experience: Experience
  languages: Language[]
  education: Education
  custom: RequirementIn[]
}

const YEARS = [1, 2, 3, 5, 7, 10]
export const LANGUAGES = ['Английский', 'Немецкий', 'Французский', 'Испанский', 'Итальянский', 'Португальский', 'Китайский',
  'Японский', 'Корейский', 'Арабский', 'Турецкий', 'Русский', 'Казахский', 'Узбекский']
export const LEVELS: { id: string; label: string }[] = [
  { id: 'A1', label: 'A1 — начальный' }, { id: 'A2', label: 'A2 — элементарный' },
  { id: 'B1', label: 'B1 — средний' }, { id: 'B2', label: 'B2 — выше среднего' },
  { id: 'C1', label: 'C1 — продвинутый' }, { id: 'C2', label: 'C2 — свободный' },
  { id: 'native', label: 'Родной' },
]
export const EDUCATION = ['среднее профессиональное', 'неоконченное высшее', 'высшее', 'высшее (магистратура или специалитет)', 'учёная степень']

const meta = (): Meta => ({ kind: 'must', weight: 1 })
export const emptyDraft = (): RequirementDraft => ({
  experience: { years: 0, area: '', ...meta() },
  languages: [],
  education: { level: '', field: '', ...meta() },
  custom: [],
})

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
// «английский язык» и «Английский» дают одно и то же название.
const langName = (s: string) => cap(s.trim().replace(/\s+язык$/i, '').trim())
const levelLabel = (id: string) => LEVELS.find((l) => l.id === id)?.label.split(' — ')[1] ?? ''

export const experienceText = (e: Experience) =>
  `Опыт работы от ${e.years} ${plural(e.years, 'года', 'лет', 'лет')}${e.area.trim() ? `: ${e.area.trim()}` : ''}`
export const languageText = (l: Language) => l.level === 'native'
  ? `${langName(l.name)} язык: родной`
  : `${langName(l.name)} язык: уровень не ниже ${l.level} (${levelLabel(l.level)})`
export const educationText = (e: Education) =>
  `Образование: ${e.level}${e.field.trim() ? `, направление: ${e.field.trim()}` : ''}`

/** Черновик → список требований для API: сначала основные, затем свои. Пустые поля пропускаются. */
export function toRequirements(d: RequirementDraft): RequirementIn[] {
  const out: RequirementIn[] = []
  const add = (text: string, m: Meta) => out.push({ text, kind: m.kind, weight: m.weight })
  if (d.experience.years > 0) add(experienceText(d.experience), d.experience)
  if (d.education.level) add(educationText(d.education), d.education)
  for (const l of d.languages) if (l.name.trim() && l.level) add(languageText(l), l)
  for (const r of d.custom) if (r.text.trim()) out.push({ ...r, text: r.text.trim() })
  return out
}

const EXP_RE = /^Опыт работы от (\d+) (?:года|лет)(?:: (.+))?$/
const LANG_RE = /^(.+?) язык: (?:родной|уровень не ниже (A1|A2|B1|B2|C1|C2)\b.*)$/
const EDU_RE = /^Образование: (.+?)(?:, направление: (.+))?$/

/** Список требований → черновик: строки, которые мы сами собрали из полей, снова становятся полями. */
export function fromRequirements(reqs: RequirementIn[]): RequirementDraft {
  const d = emptyDraft()
  let exp = false, edu = false
  for (const r of reqs) {
    const m = { kind: r.kind, weight: r.weight ?? 1 }
    const text = r.text.trim()
    let x: RegExpMatchArray | null
    if (!exp && (x = text.match(EXP_RE)) && Number(x[1]) > 0) {
      d.experience = { years: Number(x[1]), area: x[2] ?? '', ...m }
      exp = true
    } else if ((x = text.match(LANG_RE))) {
      d.languages.push({ name: x[1], level: x[2] ?? 'native', ...m })
    } else if (!edu && (x = text.match(EDU_RE)) && EDUCATION.includes(x[1])) {
      d.education = { level: x[1], field: x[2] ?? '', ...m }
      edu = true
    } else d.custom.push({ ...r, weight: r.weight ?? 1 })
  }
  return d
}

function MetaSelects<T extends Meta>({ value, onChange, weights, label, off }: {
  value: T; onChange: (patch: Partial<Meta>) => void; weights: boolean; label: string; off?: boolean
}) {
  return <>
    <select aria-label={`${label}: тип`} value={value.kind} disabled={off} onChange={(e) => onChange({ kind: e.target.value as Kind })}>
      <option value="must">{KIND_LABEL.must}</option>
      <option value="nice">{KIND_LABEL.nice}</option>
    </select>
    {weights && <select aria-label={`${label}: важность`} value={value.weight} disabled={off} onChange={(e) => onChange({ weight: Number(e.target.value) })}>
      <option value={1}>обычное</option>
      <option value={2}>важное ×2</option>
      <option value={3}>ключевое ×3</option>
    </select>}
  </>
}

/** Поля требований вакансии: основные (опыт, языки, образование) и свои. weights — показывать важность ×1…×3. */
export function RequirementFields({ value, onChange, weights = false }: {
  value: RequirementDraft; onChange: (d: RequirementDraft) => void; weights?: boolean
}) {
  const { experience: exp, languages, education: edu, custom } = value
  const set = (patch: Partial<RequirementDraft>) => onChange({ ...value, ...patch })
  const setLang = (i: number, patch: Partial<Language>) => set({ languages: languages.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const setCustom = (i: number, patch: Partial<RequirementIn>) => set({ custom: custom.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const yearOptions = YEARS.includes(exp.years) || exp.years === 0 ? YEARS : [...YEARS, exp.years].sort((a, b) => a - b)
  const cls = `req-basic${weights ? ' with-weight' : ''}`

  return <div className="stack">
    <section className="req-group" aria-labelledby="req-basic-title">
      <h3 id="req-basic-title">Основные требования</h3>
      <p className="muted small">Заполните то, что важно для вакансии. Пустые поля в требования не попадут.</p>

      <div className={cls}>
        <span className="req-label">Опыт работы</span>
        <div className="req-controls">
          <select aria-label="Опыт работы" value={exp.years} onChange={(e) => set({ experience: { ...exp, years: Number(e.target.value) } })}>
            <option value={0}>не требуется</option>
            {yearOptions.map((y) => <option key={y} value={y}>от {y} {plural(y, 'года', 'лет', 'лет')}</option>)}
          </select>
          <input aria-label="Область опыта" placeholder="область, если важна" value={exp.area} disabled={!exp.years}
            onChange={(e) => set({ experience: { ...exp, area: e.target.value } })} />
        </div>
        <MetaSelects value={exp} weights={weights} label="Опыт работы" off={!exp.years} onChange={(p) => set({ experience: { ...exp, ...p } })} />
      </div>

      <div className={cls}>
        <span className="req-label">Образование</span>
        <div className="req-controls">
          <select aria-label="Образование" value={edu.level} onChange={(e) => set({ education: { ...edu, level: e.target.value } })}>
            <option value="">не важно</option>
            {EDUCATION.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
          <input aria-label="Направление образования" placeholder="направление, если важно" value={edu.field} disabled={!edu.level}
            onChange={(e) => set({ education: { ...edu, field: e.target.value } })} />
        </div>
        <MetaSelects value={edu} weights={weights} label="Образование" off={!edu.level} onChange={(p) => set({ education: { ...edu, ...p } })} />
      </div>

      {languages.map((l, i) => (
        <div key={i} className={cls}>
          <span className="req-label">{i === 0 ? 'Языки' : ''}</span>
          <div className="req-controls">
            <input aria-label={`Язык ${i + 1}`} list="req-languages" placeholder="язык" value={l.name}
              onChange={(e) => setLang(i, { name: e.target.value })} />
            <select aria-label={`Уровень языка ${i + 1}`} value={l.level} onChange={(e) => setLang(i, { level: e.target.value })}>
              {LEVELS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </div>
          <MetaSelects value={l} weights={weights} label={`Язык ${i + 1}`} onChange={(p) => setLang(i, p)} />
          <button className="btn-link" aria-label={`Убрать язык ${i + 1}`} onClick={() => set({ languages: languages.filter((_, j) => j !== i) })}>Убрать</button>
        </div>
      ))}
      <div className={cls}>
        <span className="req-label">{languages.length ? '' : 'Языки'}</span>
        <div><button className="btn" onClick={() => set({ languages: [...languages, { name: languages.length ? '' : 'Английский', level: 'B2', ...meta() }] })}>
          Добавить язык</button></div>
      </div>
      <datalist id="req-languages">{LANGUAGES.map((n) => <option key={n} value={n} />)}</datalist>
    </section>

    <section className="req-group" aria-labelledby="req-custom-title">
      <h3 id="req-custom-title">Свои требования</h3>
      {!custom.length && <p className="muted small">Навыки, инструменты, сертификаты: всё, что не вошло в основные.</p>}
      {custom.map((r, i) => (
        <div key={i} className={`req-edit${weights ? '' : ' no-weight'}`}>
          <input aria-label={`Требование ${i + 1}`} value={r.text} placeholder="Например, знание SQL" onChange={(e) => setCustom(i, { text: e.target.value })} />
          <MetaSelects value={{ kind: r.kind, weight: r.weight ?? 1 }} weights={weights} label={`Требование ${i + 1}`} onChange={(p) => setCustom(i, p)} />
          <button className="btn-link" aria-label={`Удалить требование ${i + 1}`} onClick={() => set({ custom: custom.filter((_, j) => j !== i) })}>Удалить</button>
        </div>
      ))}
      <div><button className="btn" onClick={() => set({ custom: [...custom, { text: '', kind: 'must', weight: 1 }] })}>Добавить своё требование</button></div>
    </section>
  </div>
}

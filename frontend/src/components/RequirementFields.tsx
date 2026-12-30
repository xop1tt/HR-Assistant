import { LANG, tr } from '../i18n'
import { useRowKeys } from '../keys'
import { HELP } from '../help'
import { Info } from './Info'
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
export const LANGUAGES = [tr('Английский'), tr('Немецкий'), tr('Французский'), tr('Испанский'), tr('Итальянский'), tr('Португальский'), tr('Китайский'),
  tr('Японский'), tr('Корейский'), tr('Арабский'), tr('Турецкий'), tr('Русский'), tr('Казахский'), tr('Узбекский')]
export const LEVELS: { id: string; label: string }[] = [
  { id: 'A1', label: tr('A1 — начальный') }, { id: 'A2', label: tr('A2 — элементарный') },
  { id: 'B1', label: tr('B1 — средний') }, { id: 'B2', label: tr('B2 — выше среднего') },
  { id: 'C1', label: tr('C1 — продвинутый') }, { id: 'C2', label: tr('C2 — свободный') },
  { id: 'native', label: tr('Родной') },
]
export const EDUCATION = [tr('среднее профессиональное'), tr('неоконченное высшее'), tr('высшее'), tr('высшее (магистратура или специалитет)'), tr('учёная степень')]

const meta = (): Meta => ({ kind: 'must', weight: 1 })
export const emptyDraft = (): RequirementDraft => ({
  experience: { years: 0, area: '', ...meta() },
  languages: [],
  education: { level: '', field: '', ...meta() },
  custom: [],
})

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
// «английский язык» и «Английский» дают одно и то же название.
const langName = (s: string) => cap(s.trim().replace(/(?<!\s)\s+(?:язык|language)$/i, ''))
const levelLabel = (id: string) => LEVELS.find((l) => l.id === id)?.label.split(' — ')[1] ?? ''

export const experienceText = (e: Experience) =>
  tr`Опыт работы от ${e.years} ${plural(e.years, 'года', 'лет', 'лет')}${e.area.trim() ? `: ${e.area.trim()}` : ''}`
export const languageText = (l: Language) => l.level === 'native'
  ? tr`${langName(l.name)} язык: родной`
  : tr`${langName(l.name)} язык: уровень не ниже ${l.level} (${levelLabel(l.level)})`
export const educationText = (e: Education) =>
  tr`Образование: ${e.level}${e.field.trim() ? tr`, направление: ${e.field.trim()}` : ''}`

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

// Разбираем только строки на языке интерфейса. Требование на другом языке остаётся «своим»: иначе его текст
// переписался бы при сохранении, и готовые оценки по нему устарели бы.
const [EXP_RE, LANG_RE, EDU_RE] = LANG === 'en' ? [
  /^(\d+)\+ years? of experience(?:: (.+))?$/,
  /^(.+?): (?:native|(A1|A2|B1|B2|C1|C2)\b.* or higher)$/,
  /^Education: (.+?)(?:, field: (.+))?$/,
] : [
  /^Опыт работы от (\d+) (?:года|лет)(?:: (.+))?$/,
  /^(.+?) язык: (?:родной|уровень не ниже (A1|A2|B1|B2|C1|C2)\b.*)$/,
  /^Образование: (.+?)(?:, направление: (.+))?$/,
]

/** Список требований → черновик: строки, которые мы сами собрали из полей, снова становятся полями. */
export function fromRequirements(reqs: RequirementIn[]): RequirementDraft {
  const draft = emptyDraft()
  let exp = false, edu = false
  for (const r of reqs) {
    const own = { kind: r.kind, weight: r.weight ?? 1 }
    const text = r.text.trim()
    let match: RegExpMatchArray | null
    if (!exp && (match = text.match(EXP_RE)) && Number(match[1]) > 0) {
      draft.experience = { years: Number(match[1]), area: match[2] ?? '', ...own }
      exp = true
    } else if ((match = text.match(LANG_RE)) && match[1]) {
      draft.languages.push({ name: match[1], level: match[2] ?? 'native', ...own })
    } else if (!edu && (match = text.match(EDU_RE)) && match[1] && EDUCATION.includes(match[1])) {
      draft.education = { level: match[1], field: match[2] ?? '', ...own }
      edu = true
    } else draft.custom.push({ ...r, weight: r.weight ?? 1 })
  }
  return draft
}

function MetaSelects<T extends Meta>({ value, onChange, weights, label, off }: {
  value: T; onChange: (patch: Partial<Meta>) => void; weights: boolean; label: string; off?: boolean
}) {
  return <>
    <select aria-label={tr`${label}: тип`} value={value.kind} disabled={off} onChange={(e) => onChange({ kind: e.target.value as Kind })}>
      <option value="must">{KIND_LABEL.must}</option>
      <option value="nice">{KIND_LABEL.nice}</option>
    </select>
    {weights && <select aria-label={tr`${label}: важность`} value={value.weight} disabled={off} onChange={(e) => onChange({ weight: Number(e.target.value) })}>
      <option value={1}>{tr('обычное')}</option>
      <option value={2}>{tr('важное ×2')}</option>
      <option value={3}>{tr('ключевое ×3')}</option>
    </select>}
  </>
}

interface BasicRowProps<T extends Meta> { value: T; cls: string; weights: boolean; onChange: (patch: Partial<T>) => void }

function ExperienceRow({ value, cls, weights, onChange }: BasicRowProps<Experience>) {
  const yearOptions = YEARS.includes(value.years) || value.years === 0 ? YEARS : [...YEARS, value.years].toSorted((a, b) => a - b)
  return (
    <div className={cls}>
      <span className="req-label">{tr('Опыт работы')}</span>
      <div className="req-controls">
        <select aria-label={tr('Опыт работы')} value={value.years} onChange={(e) => onChange({ years: Number(e.target.value) })}>
          <option value={0}>{tr('не требуется')}</option>
          {yearOptions.map((y) => <option key={y} value={y}>{tr`от ${y} ${plural(y, 'года', 'лет', 'лет')}`}</option>)}
        </select>
        <input aria-label={tr('Область опыта')} placeholder={tr('область, если важна')} value={value.area} disabled={!value.years}
          onChange={(e) => onChange({ area: e.target.value })} />
      </div>
      <MetaSelects value={value} weights={weights} label={tr('Опыт работы')} off={!value.years} onChange={onChange} />
    </div>
  )
}

function EducationRow({ value, cls, weights, onChange }: BasicRowProps<Education>) {
  return (
    <div className={cls}>
      <span className="req-label">{tr('Образование')}</span>
      <div className="req-controls">
        <select aria-label={tr('Образование')} value={value.level} onChange={(e) => onChange({ level: e.target.value })}>
          <option value="">{tr('не важно')}</option>
          {EDUCATION.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
        <input aria-label={tr('Направление образования')} placeholder={tr('направление, если важно')} value={value.field} disabled={!value.level}
          onChange={(e) => onChange({ field: e.target.value })} />
      </div>
      <MetaSelects value={value} weights={weights} label={tr('Образование')} off={!value.level} onChange={onChange} />
    </div>
  )
}

/** Поля требований вакансии: основные (опыт, языки, образование) и свои. weights — показывать важность ×1…×3. */
export function RequirementFields({ value, onChange, weights = false }: {
  value: RequirementDraft; onChange: (d: RequirementDraft) => void; weights?: boolean
}) {
  const { experience: exp, languages, education: edu, custom } = value
  const set = (patch: Partial<RequirementDraft>) => onChange({ ...value, ...patch })
  const setLang = (i: number, patch: Partial<Language>) => set({ languages: languages.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const setCustom = (i: number, patch: Partial<RequirementIn>) => set({ custom: custom.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const langRows = useRowKeys(languages.length)
  const customRows = useRowKeys(custom.length)
  const cls = `req-basic${weights ? ' with-weight' : ''}`

  const addLanguage = <div><button className="btn" onClick={() => set({ languages: [...languages, { name: languages.length ? '' : tr('Английский'), level: 'B2', ...meta() }] })}>
    {tr('Добавить язык')}</button></div>
  return <div className="stack">
    <section className="req-group" aria-labelledby="req-basic-title">
      <h3 id="req-basic-title">{tr('Основные требования')}<Info about={tr('Обязательные и желательные')} text={HELP.kinds} /></h3>
      <p className="muted small">{tr('Пустые поля не учитываются.')}</p>

      <ExperienceRow value={exp} cls={cls} weights={weights} onChange={(patch) => set({ experience: { ...exp, ...patch } })} />

      <EducationRow value={edu} cls={cls} weights={weights} onChange={(patch) => set({ education: { ...edu, ...patch } })} />

      {languages.map((l, i) => (
        <div key={langRows.keys[i]} className={cls}>
          <span className="req-label">{i === 0 ? tr('Языки') : ''}</span>
          <div className="req-controls">
            <input aria-label={tr`Язык ${i + 1}`} list="req-languages" placeholder={tr('язык')} value={l.name}
              onChange={(e) => setLang(i, { name: e.target.value })} />
            <select aria-label={tr`Уровень языка ${i + 1}`} value={l.level} onChange={(e) => setLang(i, { level: e.target.value })}>
              {LEVELS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </div>
          <MetaSelects value={l} weights={weights} label={tr`Язык ${i + 1}`} onChange={(p) => setLang(i, p)} />
          <button className="btn-link" aria-label={tr`Убрать язык ${i + 1}`} onClick={() => { langRows.drop(i); set({ languages: languages.filter((_, j) => j !== i) }) }}>{tr('Убрать')}</button>
        </div>
      ))}
      <div className={cls}>
        <span className="req-label">{languages.length ? '' : tr('Языки')}</span>
        {addLanguage}
      </div>
      <datalist id="req-languages">{LANGUAGES.map((n) => <option key={n} value={n} />)}</datalist>
    </section>

    <section className="req-group" aria-labelledby="req-custom-title">
      <h3 id="req-custom-title">{tr('Свои требования')}</h3>
      {!custom.length && <p className="muted small">{tr('Навыки, инструменты, сертификаты: всё, что не вошло в основные.')}</p>}
      {custom.map((r, i) => (
        <div key={customRows.keys[i]} className={`req-edit${weights ? '' : ' no-weight'}`}>
          <input aria-label={tr`Требование ${i + 1}`} value={r.text} placeholder={tr('Например, знание SQL')} onChange={(e) => setCustom(i, { text: e.target.value })} />
          <MetaSelects value={{ kind: r.kind, weight: r.weight ?? 1 }} weights={weights} label={tr`Требование ${i + 1}`} onChange={(p) => setCustom(i, p)} />
          <button className="btn-link" aria-label={tr`Удалить требование ${i + 1}`} onClick={() => { customRows.drop(i); set({ custom: custom.filter((_, j) => j !== i) }) }}>{tr('Удалить')}</button>
        </div>
      ))}
      <div><button className="btn" onClick={() => set({ custom: [...custom, { text: '', kind: 'must', weight: 1 }] })}>{tr('Добавить своё требование')}</button></div>
    </section>
  </div>
}

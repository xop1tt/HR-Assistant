import { inBackground } from '../inBackground'
import { LOCALE, tr } from '../i18n'
import { ActionsHead, TableHead } from './TableHead'
import { HELP } from '../help'
import { Info } from './Info'
import { useState } from 'react'
import { api } from '../api'
import { applyFilters, groupOf, type Filters } from '../listing'
import { MAX_COMPARE } from '../router'
import type { Candidate, Column, Decision, Matrix, RejectReason, Requirement, Status } from '../types'
import { candName, plural } from '../ui'
import { Icon } from './Icon'
import { MenuButton, useConfirm, useToast } from './Overlay'
import { RejectDialog } from './RejectDialog'
import { usePrefs } from './Appearance'
import { SourceBadge } from './ResumeSources'

export type Seg = 'all' | 'good' | 'mid' | 'bad' | 'decided' | 'pending' | 'error'
const SEGS: { id: Seg; label: string }[] = [
  { id: 'all', label: tr('Все') }, { id: 'good', label: tr('Сильные') }, { id: 'mid', label: tr('Под вопросом') },
  { id: 'bad', label: tr('Не проходят') }, { id: 'decided', label: tr('С решением') }, { id: 'pending', label: tr('Идёт анализ') }, { id: 'error', label: tr('Ошибка') },
]
export const inSeg = (c: Candidate, s: Seg) => s === 'all' ? true : s === 'decided' ? Boolean(c.decision) : groupOf(c) === s

export const COLUMN_LABEL: Record<Column, string> = {
  score: tr('Совпадение с требованиями'), coverage: tr('Покрытие требований'), recommendation: tr('Вывод ИИ'),
  decision: tr('Решение'), uploaded: tr('Загружено'), consent: tr('Согласие на обработку'),
}
const COLS: Column[] = ['score', 'coverage', 'recommendation', 'decision', 'uploaded', 'consent']

export const REC_BADGE = { good: ['bd-good', tr('Рекомендован')], mid: ['bd-mid', tr('Под вопросом')], bad: ['bd-bad', tr('Не рекомендован')] } as const
export const DEC_BADGE: Record<Decision, [string, string]> = { invite: ['bd-good', tr('Интервью')], reserve: ['bd-info', tr('Резерв')], reject: ['bd-bad', tr('Отказ')] }
const CONSENT: Record<Candidate['consent'], string> = { unknown: tr('не отмечено'), given: tr('получено'), withdrawn: tr('отозвано') }
const date = (s: string) => new Date(s).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })

const NO_ANALYSIS = /^(Модель ИИ не подключена|Прежняя оценка была сделана демонстрационной|No AI model is connected|The previous score was produced by the demo)/

export function ScoreCell({ c }: { c: Candidate }) {
  // Без подключённой модели анализа нет — это не сбой, а причина, которую надо назвать прямо.
  if (c.status === 'error') return NO_ANALYSIS.test(c.error ?? '')
    ? <span className="badge bd-mid" title={c.error}><i />{tr('Нет анализа')}</span>
    : <span className="badge bd-bad" title={c.error}><i />{tr('Ошибка анализа')}</span>
  if (c.score === null) return <span className="muted">{tr('анализ…')}</span>
  const tone = c.recommendation === 'good' ? 'bar-good' : c.recommendation === 'bad' ? 'bar-bad' : 'bar-mid'
  return <span className="scorecell"><span className={`bar ${tone}`} aria-hidden="true"><div style={{ width: `${c.score}%` }} /></span><b>{c.score}</b>
    {c.stale && <span className="badge bd-mid" title={tr('Требования изменились после анализа')}>{tr('устарел')}</span>}</span>
}

export function CoverageDots({ cells, reqs }: { cells?: { requirement_id: string; status: Status }[]; reqs: Requirement[] }) {
  if (!cells) return <span className="faint">—</span>
  const by = new Map(cells.map((x) => [x.requirement_id, x.status]))
  const must = reqs.filter((r) => r.kind === 'must')
  const ok = must.filter((r) => by.get(r.id) === 'yes').length
  return <span className="cov-dots" role="img" aria-label={tr`Обязательных подтверждено ${ok} из ${must.length}`} title={tr`Обязательных подтверждено ${ok} из ${must.length}`}>
    {reqs.map((r) => <i key={r.id} className={`s-${by.get(r.id) ?? 'pending'}`} />)}
  </span>
}

// Таблица кандидатов вакансии: сегменты, поиск, фильтр решения, сортировка, выбор колонок,
// отметки и массовые действия (сравнить, решение для нескольких).
export function CandidateTable({ candidates, requirements, matrix, filters, onFilters, selected, onSelected, onOpen, onCompare, onChanged, onUpload, onFind }: {
  candidates: Candidate[]; requirements: Requirement[]; matrix: Matrix | null
  filters: Filters; onFilters: (f: Filters) => void; selected: string[]; onSelected: (ids: string[]) => void
  onOpen: (id: string) => void; onCompare: (ids: string[]) => void; onChanged: () => Promise<void> | void; onUpload: () => void; onFind?: () => void
}) {
  const { prefs, setUI } = usePrefs()
  const confirm = useConfirm()
  const toast = useToast()
  const [seg, setSeg] = useState<Seg>('all')
  const [rejecting, setRejecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const cols = COLS.filter((c) => prefs.ui.columns.includes(c))
  const cells = new Map(matrix?.rows.map((r) => [r.candidate.id, r.cells]) ?? [])
  const set = (patch: Partial<Filters>) => onFilters({ ...filters, ...patch })

  const filtered = applyFilters(candidates, filters)
  const rows = filtered.filter((c) => inSeg(c, seg))
  const segs = SEGS.filter((s) => !['pending', 'error'].includes(s.id) || candidates.some((c) => inSeg(c, s.id)))
  const allOn = rows.length > 0 && rows.every((c) => selected.includes(c.id))
  const flip = (id: string) => onSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
  const flipAll = () => onSelected(allOn ? selected.filter((id) => !rows.some((c) => c.id === id)) : [...new Set([...selected, ...rows.map((c) => c.id)])])
  const picked = candidates.filter((c) => selected.includes(c.id))
  const ready = picked.filter((c) => c.status === 'done')

  const decide = async (d: Decision, why?: { reason: RejectReason; comment: string }) => {
    const names = { invite: tr('пригласить на интервью'), reserve: tr('отправить в резерв'), reject: tr('отказать') }[d]
    if (!ready.length) return
    if (d !== 'reject' && !await confirm({
      title: `${names.charAt(0).toUpperCase()}${names.slice(1)}: ${ready.length} ${plural(ready.length, 'кандидат', 'кандидата', 'кандидатов')}?`,
      text: <>{tr('Решение запишется в журнал действий от вашего имени.')}{ready.length < picked.length && tr` Ещё не проанализированы: ${picked.length - ready.length}, их решение не изменится.`}</>,
      ok: tr('Подтвердить'),
    })) return
    setBusy(true)
    let fails = 0
    // oxlint-disable-next-line no-await-in-loop -- по очереди: журнал действий и SQLite в локальном режиме
    for (const c of ready) { try { await api.decide(c.id, d, why) } catch { fails++ } }
    setBusy(false)
    onSelected([])
    await onChanged()
    if (fails) toast(tr`Не удалось сохранить решение для ${fails} ${plural(fails, 'кандидата', 'кандидатов', 'кандидатов')}. Попробуйте ещё раз.`, 'error')
    else toast(tr`Решение сохранено для ${ready.length} ${plural(ready.length, 'кандидата', 'кандидатов', 'кандидатов')}`)
  }
  const one = async (c: Candidate, d: Decision | null) => {
    try { await api.decide(c.id, d); await onChanged() } catch (e) { toast((e as Error).message, 'error') }
  }

  if (!candidates.length) {
    return (
      <div className="panel-card body stack-s" style={{ alignItems: 'flex-start', padding: 20 }}>
        <h2 style={{ fontSize: 16 }}>{tr('Кандидатов пока нет')}</h2>
        <p className="muted" style={{ margin: 0 }}>{tr`Загрузите резюме в PDF, DOCX, DOC, RTF, ODT, TXT или ZIP-архивом. Сканы распознаются автоматически.${onFind && tr(' Или найдите кандидатов на hh.ru и SuperJob, если площадки подключены.')}`}</p>
        <div className="row">
          <button className="btn primary" onClick={onUpload}><Icon name="upload" />{tr('Загрузить резюме')}</button>
          {onFind && <button className="btn" onClick={onFind}><Icon name="search" />{tr('Найти на площадках')}</button>}
        </div>
      </div>
    )
  }

  return (
    <div className="stack-s" style={{ gap: 12 }}>
      <div className="toolbar" role="search">
        <div className="segmented" role="radiogroup" aria-label={tr('Группа кандидатов')}>
          {segs.map((s) => (
            <button key={s.id} role="radio" aria-checked={seg === s.id} className={seg === s.id ? 'on' : ''} onClick={() => setSeg(s.id)}>
              {s.label}<em>{filtered.filter((c) => inSeg(c, s.id)).length}</em></button>
          ))}
        </div>
        <span className="sp" />
        <input type="search" placeholder={tr('Имя кандидата')} aria-label={tr('Поиск кандидата')} value={filters.q} onChange={(e) => set({ q: e.target.value })} />
        <select aria-label={tr('Решение')} value={filters.decision} onChange={(e) => set({ decision: e.target.value as Filters['decision'] })}>
          <option value="all">{tr('Решение: любое')}</option><option value="none">{tr('Без решения')}</option>
          <option value="invite">{tr('Интервью')}</option><option value="reserve">{tr('Резерв')}</option><option value="reject">{tr('Отказ')}</option>
        </select>
        <select aria-label={tr('Сортировка')} value={filters.sort} onChange={(e) => set({ sort: e.target.value as Filters['sort'] })}>
          <option value="score">{tr('Сначала высокий балл')}</option><option value="date">{tr('Сначала новые')}</option><option value="name">{tr('По имени')}</option>
        </select>
        <MenuButton floating label={tr('Колонки')} className="btn sm" icon={<><Icon name="cols" />{tr('Колонки')}</>}>
          {() => <>
            <div className="menu-head">{tr('Какие колонки показывать')}</div>
            {COLS.map((c) => (
              <label key={c} className="menu-item switch" style={{ cursor: 'pointer' }}>
                <input type="checkbox" checked={prefs.ui.columns.includes(c)}
                  onChange={(e) => setUI({ columns: e.target.checked ? COLS.filter((x) => x === c || prefs.ui.columns.includes(x)) : prefs.ui.columns.filter((x) => x !== c) })} />
                {COLUMN_LABEL[c]}
              </label>
            ))}
          </>}
        </MenuButton>
      </div>

      {rows.length === 0 ? <div className="panel-card panel-empty">{tr('Никто не подходит под выбранные условия.')}</div> : (
        <div className="dtable-wrap">
          <table className="dtable">
            <TableHead>
              <th className="chk-cell"><input type="checkbox" checked={allOn} onChange={flipAll} aria-label={tr('Отметить всех в списке')} /></th>
              <th>{tr('Кандидат')}</th>
              {cols.map((c) => <th key={c} className={c === 'uploaded' ? 'nowrap' : ''}>{c === 'score' ? tr('Совпадение') : c === 'consent' ? tr('Согласие') : COLUMN_LABEL[c]}</th>)}
              <ActionsHead />
            </TableHead>
            <tbody>
              {rows.map((c) => {
                const on = selected.includes(c.id)
                return (
                  <tr key={c.id} className={on ? 'sel' : ''} onClick={() => onOpen(c.id)}>
                    <td className="chk-cell" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={on} onChange={() => flip(c.id)} aria-label={tr`Отметить: ${candName(c)}`} /></td>
                    <td><button className="btn-link name" style={{ padding: 0, color: 'var(--ink)' }} onClick={(e) => { e.stopPropagation(); onOpen(c.id) }}>{candName(c)}</button>
                      {c.source && c.source !== 'upload' && <div className="file"><SourceBadge c={c} /></div>}</td>
                    {cols.map((col) => <td key={col} className={col === 'uploaded' ? 'nowrap muted' : ''}>{
                      col === 'score' ? <ScoreCell c={c} />
                        : col === 'coverage' ? <CoverageDots cells={cells.get(c.id)} reqs={requirements} />
                          : col === 'recommendation' ? (c.status === 'done' && c.recommendation ? <span className={`badge ${REC_BADGE[c.recommendation][0]}`}><i />{REC_BADGE[c.recommendation][1]}</span> : <span className="faint">—</span>)
                            : col === 'decision' ? (c.decision ? <span className={`badge ${DEC_BADGE[c.decision][0]}`}>{DEC_BADGE[c.decision][1]}</span> : <span className="muted">{tr('нет')}</span>)
                              : col === 'uploaded' ? date(c.created_at)
                                : <span className={c.consent === 'given' ? 'tag-good-fg' : 'muted'}>{CONSENT[c.consent]}</span>
                    }</td>)}
                    <td className="act">
                      <MenuButton floating label={tr`Действия: ${candName(c)}`}>
                        {(close) => <>
                          <button className="menu-item" role="menuitem" onClick={() => { close(); onOpen(c.id) }}><Icon name="file" />{tr('Открыть карточку')}</button>
                          <a className="menu-item" role="menuitem" href={api.fileUrl(c.id)} onClick={close}><Icon name="download" />{tr('Скачать резюме')}</a>
                          {c.status === 'done' && <>
                            <div className="menu-sep" />
                            <button className="menu-item" role="menuitem" disabled={c.decision === 'invite'} onClick={() => { close(); inBackground(one(c, 'invite')) }}>{tr('Пригласить на интервью')}</button>
                            <button className="menu-item" role="menuitem" disabled={c.decision === 'reserve'} onClick={() => { close(); inBackground(one(c, 'reserve')) }}>{tr('В резерв')}</button>
                            <button className="menu-item" role="menuitem" disabled={c.decision === 'reject'} onClick={() => { close(); onSelected([c.id]); setRejecting(true) }}>{tr('Отказать…')}</button>
                            {c.decision && <button className="menu-item" role="menuitem" onClick={() => { close(); inBackground(one(c, null)) }}>{tr('Снять решение')}</button>}
                          </>}
                        </>}
                      </MenuButton>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="table-legend" aria-label={tr('Обозначения')}>
        <span>{tr('Покрытие требований')}<Info about={tr('Покрытие требований')} text={HELP.coverage} /></span>
        <span><i style={{ background: 'var(--good)' }} />{tr('подтверждено')}</span>
        <span><i style={{ background: 'var(--info)' }} />{tr('заявлено без фактов')}</span>
        <span><i style={{ background: 'var(--unk-bg)', boxShadow: 'inset 0 0 0 1px var(--line2)' }} />{tr('нет данных')}</span>
        <span><i style={{ background: 'var(--bad)' }} />{tr('не соответствует')}</span>
        <span>{tr('Балл')}<Info about={tr('Балл совпадения')} text={HELP.score} /></span>
        <span>{tr('Вывод ИИ')}<Info about={tr('Рекомендация ИИ')} text={HELP.recommendation} /></span>
      </div>

      {selected.length > 0 && (
        <div className="bulkbar" role="toolbar" aria-label={tr('Действия с отмеченными')}>
          <span className="count">{tr`Выбрано ${selected.length}`}</span>
          <button className="btn sm" disabled={selected.length < 2 || selected.length > MAX_COMPARE} onClick={() => onCompare(selected)}
            title={selected.length > MAX_COMPARE ? tr`Сравнить можно до ${MAX_COMPARE} кандидатов` : selected.length < 2 ? tr('Отметьте ещё хотя бы одного') : undefined}><Icon name="cols" />{tr('Сравнить')}</button>
          <span className="vsep" />
          <button className="btn sm good" disabled={busy || !ready.length} onClick={() => decide('invite')}>{tr('Пригласить')}</button>
          <button className="btn sm" disabled={busy || !ready.length} onClick={() => decide('reserve')}>{tr('В резерв')}</button>
          <button className="btn sm danger" disabled={busy || !ready.length} onClick={() => setRejecting(true)}>{tr('Отказать')}</button>
          <span className="vsep" />
          <button className="btn sm ghost" onClick={() => onSelected([])}>{tr('Снять выбор')}</button>
        </div>
      )}
      {rejecting && <RejectDialog name={ready.length === 1 && ready[0] ? candName(ready[0]) : `${ready.length} ${plural(ready.length, 'кандидат', 'кандидата', 'кандидатов')}`}
        onCancel={() => setRejecting(false)} onConfirm={(reason, comment) => { setRejecting(false); inBackground(decide('reject', { reason, comment })) }} />}
    </div>
  )
}

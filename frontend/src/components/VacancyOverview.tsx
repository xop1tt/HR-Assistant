import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import type { Candidate, Vacancy } from '../types'
import { Icon } from './Icon'
import { Coverage, PoolSummaryCard, ProcessingQueue } from './VacancyInsights'

// Сводка вакансии в рабочей области: что уже есть, требования и действия.
export function VacancyOverview({ vacancy, candidates, uploading, onUpload, onEdit, onReanalyze, onOpenCandidate }: {
  vacancy: Vacancy; candidates: Candidate[]; uploading: boolean
  onUpload: () => void; onEdit: () => void; onReanalyze: () => void; onOpenCandidate: (id: string) => void
}) {
  const done = candidates.filter((c) => c.status === 'done')
  const count = (r: string) => done.filter((c) => c.recommendation === r).length
  const waiting = done.filter((c) => !c.decision).length
  const processing = candidates.filter((c) => c.status === 'uploaded' || c.status === 'processing').length
  const errors = candidates.filter((c) => c.status === 'error').length
  const stale = candidates.filter((c) => c.stale).length
  const must = vacancy.requirements.filter((r) => r.kind === 'must')
  const nice = vacancy.requirements.filter((r) => r.kind === 'nice')

  return (
    <div className="overview" style={{ maxWidth: 1000 }}>
      {stale > 0 && (
        <div className="stale-box" style={{ borderRadius: 8 }}>
          <Icon name="alert" />{tr`У ${stale} кандидатов анализ сделан по старым требованиям.`}
          <button className="btn-link" onClick={onReanalyze}>{tr('Пересчитать')}</button>
        </div>
      )}

      {candidates.length === 0 ? (
        <div className="card stack-s" style={{ alignItems: 'flex-start' }}>
          <h3>{tr('Кандидатов пока нет')}</h3>
          <p className="muted" style={{ margin: 0 }}>{tr('PDF, DOCX, DOC, RTF, ODT, TXT или ZIP-архив. Сканы тоже подходят.')}</p>
          <button className="btn primary" onClick={onUpload} disabled={uploading}>{tr('Загрузить резюме')}</button>
        </div>
      ) : (
        <div className="kpis">
          <div><b>{candidates.length}</b><span className="muted small">{tr('кандидатов')}</span></div>
          <div><b className="tag-good-fg">{count('good')}</b><span className="muted small">{tr('рекомендованы ИИ')}</span></div>
          <div><b className="tag-mid-fg">{count('mid')}</b><span className="muted small">{tr('под вопросом')}</span></div>
          <div><b>{waiting}</b><span className="muted small">{tr('ждут вашего решения')}</span></div>
          {(processing > 0 || errors > 0) && <div><b>{processing}</b><span className="muted small">{tr`в обработке${errors ? tr`, ошибок: ${errors}` : ''}`}</span></div>}
        </div>
      )}

      <ProcessingQueue vacancyId={vacancy.id} candidates={candidates} onOpen={onOpenCandidate} />
      <PoolSummaryCard vacancy={vacancy} candidates={candidates} onOpen={onOpenCandidate} />
      <Coverage vacancy={vacancy} candidates={candidates} />

      <section className="card stack-s">
        <div className="row between">
          <h3>{tr('Требования')}<Info about={tr('Обязательные и желательные')} text={HELP.kinds} /></h3>
          <button className="btn-link small" onClick={onEdit}>{tr('Изменить')}</button>
        </div>
        <div className="req-cols">
          <div className="stack-s"><span className="muted small">{tr('Обязательные')}</span>
            {must.length ? <ul>{must.map((r) => <li key={r.id}>{r.text}{(r.weight ?? 1) > 1 && <span className="muted small"> · {r.weight === 3 ? tr('ключевое') : tr('важное')} ×{r.weight}</span>}</li>)}</ul> : <span className="muted">{tr('Нет')}</span>}</div>
          <div className="stack-s"><span className="muted small">{tr('Желательные')}</span>
            {nice.length ? <ul>{nice.map((r) => <li key={r.id}>{r.text}{(r.weight ?? 1) > 1 && <span className="muted small"> · {r.weight === 3 ? tr('ключевое') : tr('важное')} ×{r.weight}</span>}</li>)}</ul> : <span className="muted">{tr('Нет')}</span>}</div>
        </div>
      </section>
    </div>
  )
}

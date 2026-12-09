import type { Candidate, Vacancy, VacancySummary } from '../types'
import { Icon } from './Icon'
import { Coverage, PoolSummaryCard, ProcessingQueue } from './VacancyInsights'

// Сводка вакансии в рабочей области: что уже есть, требования и действия.
export function VacancyOverview({ vacancy, candidates, uploading, onUpload, onEdit, onDuplicate, onDelete, onReanalyze, onCompare, onTriage, onOpenCandidate }: {
  vacancy: Vacancy; candidates: Candidate[]; uploading: boolean
  onUpload: () => void; onEdit: () => void; onDuplicate: () => void; onDelete?: () => void; onReanalyze: () => void; onCompare: () => void; onTriage: () => void
  onOpenCandidate: (id: string) => void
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
    <div className="overview">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div className="stack-s">
          <h1>{vacancy.title}</h1>
          <span className="muted small">Создана {new Date(vacancy.created_at).toLocaleDateString('ru-RU')}</span>
        </div>
        <div className="row">
          <button className="btn" onClick={onTriage} disabled={!candidates.some((c) => c.status === 'done' && !c.decision)}
            title="Кандидаты без решения по одному, с клавишами"><span className="row"><Icon name="triage" />Разбор по одному</span></button>
          <button className="btn" onClick={onCompare} disabled={!candidates.length}><span className="row"><Icon name="cols" />Сравнение</span></button>
          <button className="btn primary" onClick={onUpload} disabled={uploading}><span className="row"><Icon name="upload" />{uploading ? 'Загружаем…' : 'Загрузить резюме'}</span></button>
        </div>
      </div>

      {stale > 0 && (
        <div className="stale-box" style={{ borderRadius: 8 }}>
          <Icon name="alert" />У {stale} кандидатов анализ сделан по старым требованиям.
          <button className="btn-link" onClick={onReanalyze}>Пересчитать</button>
        </div>
      )}

      {candidates.length === 0 ? (
        <div className="card stack-s" style={{ alignItems: 'flex-start' }}>
          <h3>Кандидатов пока нет</h3>
          <p className="muted" style={{ margin: 0 }}>Загрузите резюме в PDF, DOCX, DOC, RTF, ODT, TXT или ZIP-архивом. Сканы распознаются автоматически.</p>
          <button className="btn primary" onClick={onUpload} disabled={uploading}>Загрузить резюме</button>
        </div>
      ) : (
        <div className="kpis">
          <div><b>{candidates.length}</b><span className="muted small">кандидатов</span></div>
          <div><b className="tag-good-fg">{count('good')}</b><span className="muted small">рекомендованы ИИ</span></div>
          <div><b className="tag-mid-fg">{count('mid')}</b><span className="muted small">под вопросом</span></div>
          <div><b>{waiting}</b><span className="muted small">ждут вашего решения</span></div>
          {(processing > 0 || errors > 0) && <div><b>{processing}</b><span className="muted small">в обработке{errors ? `, ошибок: ${errors}` : ''}</span></div>}
        </div>
      )}

      <ProcessingQueue vacancyId={vacancy.id} candidates={candidates} onOpen={onOpenCandidate} />
      <PoolSummaryCard vacancy={vacancy} candidates={candidates} onOpen={onOpenCandidate} />
      <Coverage vacancy={vacancy} candidates={candidates} />

      <section className="card stack-s">
        <div className="row between">
          <h3>Требования</h3>
          <button className="btn-link small" onClick={onEdit}>Изменить</button>
        </div>
        <div className="req-cols">
          <div className="stack-s"><span className="muted small">Обязательные · вес 2</span>
            {must.length ? <ul>{must.map((r) => <li key={r.id}>{r.text}{(r.weight ?? 1) > 1 && <span className="muted small"> · {r.weight === 3 ? 'ключевое' : 'важное'} ×{r.weight}</span>}</li>)}</ul> : <span className="muted">Нет</span>}</div>
          <div className="stack-s"><span className="muted small">Желательные · вес 1</span>
            {nice.length ? <ul>{nice.map((r) => <li key={r.id}>{r.text}{(r.weight ?? 1) > 1 && <span className="muted small"> · {r.weight === 3 ? 'ключевое' : 'важное'} ×{r.weight}</span>}</li>)}</ul> : <span className="muted">Нет</span>}</div>
        </div>
      </section>

      <div className="row">
        <button className="btn-link small" onClick={onDuplicate}>Создать копию вакансии</button>
        {onDelete && <button className="btn-link small danger-link" onClick={onDelete}>Удалить вакансию</button>}
      </div>
    </div>
  )
}

export function VacancyCards({ vacancies, onOpen, onNew }: { vacancies: VacancySummary[]; onOpen: (id: string) => void; onNew: () => void }) {
  if (!vacancies.length) {
    return (
      <div className="overview">
        <h1>Начните с вакансии</h1>
        <p className="muted">Вставьте текст вакансии: ИИ выделит обязательные и желательные требования, вы их проверите и загрузите резюме.</p>
        <div><button className="btn primary" onClick={onNew}>Новая вакансия</button></div>
      </div>
    )
  }
  return (
    <div className="overview">
      <h1>Вакансии</h1>
      <div className="kpis">
        {vacancies.map((v) => (
          <button key={v.id} className="card item" style={{ textAlign: 'left' }} onClick={() => onOpen(v.id)}>
            <span className="b">{v.title}</span>
            <span className="muted small">{v.candidates_total} резюме · проанализировано {v.candidates_done} · рекомендовано {v.candidates_good}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

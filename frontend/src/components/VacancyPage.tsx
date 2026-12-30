import { LOCALE, tr } from '../i18n'
import type { ReactNode } from 'react'
import { api } from '../api'
import { HELP } from '../help'
import type { Route, VacancyTab } from '../router'
import type { Candidate, Vacancy } from '../types'
import { Icon } from './Icon'
import { Info } from './Info'
import { MenuButton } from './Overlay'

/** Страница вакансии: шапка с действиями и вкладки. Содержимое вкладки приходит в children. */
export function VacancyPage({ vacancy, candidates, tab, pending, uploading, admin, go, onUpload, onFind, onEdit, onReanalyze, onDuplicate, onDelete, children }: {
  vacancy: Vacancy; candidates: Candidate[]; tab: VacancyTab; pending: boolean; uploading: boolean; admin: boolean; go: (r: Route) => void
  onUpload: () => void; onFind: () => void; onEdit: () => void; onReanalyze: () => void; onDuplicate: () => void; onDelete: () => void
  children: ReactNode
}) {
  const stale = candidates.filter((c) => c.stale).length
  return (
    <div className="page">
      <div className="page-title">
        <div>
          <h1>{vacancy.title}<Info about={tr('Работа с вакансией')} text={HELP.vacancy} /></h1>
          <div className="sub">{tr`${candidates.length} резюме · создана ${new Date(vacancy.created_at).toLocaleDateString(LOCALE)}`}
            {pending && tr(' · идёт анализ')}</div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => go({ page: 'triage', vacancyId: vacancy.id })}><Icon name="check" />{tr('Разбор по одному')}</button>
          <button className="btn" onClick={() => go({ page: 'compare', vacancyId: vacancy.id })}>{tr('Матрица')}</button>
          <button className="btn primary" disabled={uploading} onClick={onUpload}>{uploading ? tr('Загружаем…') : tr('Загрузить резюме')}</button>
          {/* Редкие действия — в меню «…», чтобы в шапке оставались ежедневные: загрузка и разбор. */}
          <MenuButton label={tr('Действия с вакансией')} listClassName="right">
            {(close) => <>
              <button className="menu-item" role="menuitem" onClick={() => { close(); onFind() }}><Icon name="search" />{tr('Найти на площадках')}</button>
              <a className="menu-item" role="menuitem" href={api.matrixXlsxUrl(vacancy.id)} onClick={close}><Icon name="download" />{tr('Скачать в Excel')}</a>
              <div className="menu-sep" role="separator" />
              <button className="menu-item" role="menuitem" onClick={() => { close(); onEdit() }}><Icon name="edit" />{tr('Изменить требования')}</button>
              <button className="menu-item" role="menuitem" onClick={() => { close(); onDuplicate() }}><Icon name="copy" />{tr('Создать копию')}</button>
              {stale > 0 && <button className="menu-item" role="menuitem" onClick={() => { close(); onReanalyze() }}><Icon name="refresh" />{tr`Пересчитать устаревшие (${stale})`}</button>}
              {admin && <><div className="menu-sep" role="separator" />
                <button className="menu-item danger" role="menuitem" onClick={() => { close(); onDelete() }}><Icon name="trash" />{tr('Удалить вакансию…')}</button></>}
            </>}
          </MenuButton>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label={tr('Разделы вакансии')}>
        <button role="tab" aria-selected={tab === 'candidates'} className={tab === 'candidates' ? 'tab on' : 'tab'}
          onClick={() => go({ page: 'vacancies', vacancyId: vacancy.id })}>{tr('Кандидаты')}<span className="cnt">{candidates.length}</span></button>
        <button role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'tab on' : 'tab'}
          onClick={() => go({ page: 'vacancies', vacancyId: vacancy.id, tab: 'overview' })}>{tr('Обзор и требования')}<span className="cnt">{vacancy.requirements.length}</span></button>
      </div>
      {tab === 'candidates' && stale > 0 && <div className="stale-box" style={{ borderRadius: 'var(--r-sm)' }}>
        <Icon name="alert" />{tr`У ${stale} кандидатов анализ сделан по старым требованиям.`}
        <button className="btn-link" onClick={onReanalyze}>{tr('Пересчитать')}</button>
      </div>}
      {children}
    </div>
  )
}

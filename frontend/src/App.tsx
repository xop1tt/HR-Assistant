import { useCallback, useEffect, useRef, useState } from 'react'
import { api, setUnauthorizedHandler } from './api'
import { AuthScreen, ChangePassword, InviteScreen } from './components/Auth'
import { Users } from './components/Users'
import { AISettings, BudgetNotice } from './components/AISettings'
import { SettingsPage } from './components/Settings'
import { Reports } from './components/Admin'
import { RequirementsEditor } from './components/RequirementsEditor'
import { CandidateList } from './components/CandidateList'
import { Compare } from './components/Compare'
import { CompareView } from './components/CompareView'
import { ListFilters } from './components/ListFilters'
import { Today } from './components/Today'
import { Triage } from './components/Triage'
import { DEFAULT_FILTERS, type Filters } from './listing'
import { Report } from './components/Report'
import { Wizard } from './components/Wizard'
import { Rail } from './components/Rail'
import { EvidencePane } from './components/EvidencePane'
import { VacancyOverview, VacancyCards } from './components/VacancyOverview'
import { Icon } from './components/Icon'
import type { Candidate, CandidateDetail, Matrix, User, Vacancy, VacancySummary } from './types'

import { MAX_COMPARE, useRoute, type Route } from './router'
import { OwnerContext } from './ui'

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  const [changing, setChanging] = useState(false)

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null))
    api.me().then(setUser).catch(() => setUser(null))
  }, [])

  if (user === undefined) return <div className="empty">Загрузка…</div>
  const inviteToken = /^#\/invite\/([\w-]+)/.exec(location.hash)?.[1]
  if (user === null && inviteToken) return <InviteScreen token={inviteToken} onSignedIn={setUser} />
  if (user === null) return <AuthScreen onSignedIn={setUser} />
  if (user.must_change_password || changing) {
    return <ChangePassword forced={user.must_change_password}
      onCancel={user.must_change_password ? undefined : () => setChanging(false)}
      onDone={async () => { setChanging(false); setUser(await api.me()) }} />
  }
  return <Workspace user={user} onChangePassword={() => setChanging(true)}
    onLogout={async () => { await api.logout().catch(() => {}); setUser(null) }} />
}

const EV_KEY = 'hra.evidenceOpen'
const readFlag = (key: string, def: boolean) => {
  try { const v = localStorage.getItem(key); return v === null ? def : v === '1' } catch { return def }
}
const saveFlag = (key: string, v: boolean) => { try { localStorage.setItem(key, v ? '1' : '0') } catch { /* нет хранилища */ } }

function Workspace({ user, onLogout, onChangePassword }: { user: User; onLogout: () => void; onChangePassword: () => void }) {
  const [route, go] = useRoute()
  // Последний маршрут рабочего места: к нему возвращаемся после «Пользователей» и «Отчётов».
  const lastWork = useRef<Route>({ page: 'vacancies' })
  const isWork = route.page === 'vacancies' || route.page === 'compare' || route.page === 'triage'
  if (isWork) lastWork.current = route
  const work = isWork ? route : lastWork.current
  const vacancyId = 'vacancyId' in work ? work.vacancyId ?? null : null
  const candId = work.page === 'vacancies' || work.page === 'triage' ? work.candidateId ?? null : null
  const triaging = work.page === 'triage'
  const comparing = work.page === 'compare'
  const compareIds = work.page === 'compare' && work.ids ? work.ids : null

  const [editOpen, setEditOpen] = useState(false)
  const [vacancies, setVacancies] = useState<VacancySummary[]>([])
  const [vacancy, setVacancy] = useState<Vacancy | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [detail, setDetail] = useState<CandidateDetail | null>(null)
  const [matrix, setMatrix] = useState<Matrix | null>(null)
  const [wizard, setWizard] = useState(false)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [evOpen, setEvOpen] = useState(() => readFlag(EV_KEY, window.innerWidth >= 1280))
  const [activeReq, setActiveReq] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS)
  const [selected, setSelected] = useState<string[]>([])
  const toggleSelect = (id: string) => setSelected((s) =>
    s.includes(id) ? s.filter((x) => x !== id) : s.length >= MAX_COMPARE ? s : [...s, id])
  const compareSelected = () => vacancyId && selected.length >= 2 && go({ page: 'compare', vacancyId, ids: selected })
  // Отметки живут в пределах вакансии; при открытии ссылки на сравнение отмечаем его участников.
  useEffect(() => { setSelected([]); setFilters(DEFAULT_FILTERS) }, [vacancyId])
  const idsKey = compareIds?.join(',') ?? ''
  useEffect(() => { if (idsKey) setSelected(idsKey.split(',')) }, [idsKey])

  const activate = (id: string | null) => {
    setActiveReq(id)
    if (id && !evOpen) { setEvOpen(true); saveFlag(EV_KEY, true) }
  }
  const toggleEv = () => setEvOpen((v) => { saveFlag(EV_KEY, !v); return !v })

  const loadVacancies = useCallback(async () => {
    try { setVacancies(await api.vacancies()) } catch (e) { setError((e as Error).message) }
  }, [])

  const loadVacancy = useCallback(async (id: string) => {
    const [v, c] = await Promise.all([api.vacancy(id), api.candidates(id)])
    setVacancy(v)
    setCandidates(c)
  }, [])

  const loadDetail = useCallback(async (id: string) => setDetail(await api.candidate(id)), [])

  useEffect(() => { loadVacancies() }, [loadVacancies])
  useEffect(() => {
    setMatrix(null)
    if (!vacancyId) { setVacancy(null); setCandidates([]); return }
    loadVacancy(vacancyId).catch((e) => setError(e.message))
  }, [vacancyId, loadVacancy])
  useEffect(() => {
    setActiveReq(null)
    if (!candId) { setDetail(null); return }
    loadDetail(candId).catch((e) => setError(e.message))
  }, [candId, loadDetail])
  useEffect(() => {
    if (comparing && vacancyId) api.matrix(vacancyId).then(setMatrix).catch((e) => setError(e.message))
  }, [comparing, vacancyId, candidates])

  // Пока идёт анализ, обновляем список раз в 2 секунды.
  const pending = candidates.some((c) => c.status === 'uploaded' || c.status === 'processing')
  useEffect(() => {
    if (!pending || !vacancyId) return
    const t = setInterval(async () => {
      await loadVacancy(vacancyId)
      if (candId) await loadDetail(candId)
    }, 2000)
    return () => clearInterval(t)
  }, [pending, vacancyId, candId, loadVacancy, loadDetail])
  useEffect(() => { if (!pending) loadVacancies() }, [pending, loadVacancies])

  const refresh = async () => {
    if (vacancyId) await loadVacancy(vacancyId)
    if (candId) await loadDetail(candId)
  }

  const upload = async (files: FileList | null) => {
    if (!files?.length || !vacancyId) return
    setUploading(true)
    try {
      const r = await api.upload(vacancyId, Array.from(files))
      if (r.errors.length) setError('Не загружены: ' + r.errors.map((e) => `${e.file_name} (${e.error})`).join('; '))
      await loadVacancy(vacancyId)
    } catch (e) { setError((e as Error).message) } finally { setUploading(false) }
  }
  const pickFiles = () => fileInput.current?.click()

  const openVacancy = (id: string) => go({ page: 'vacancies', vacancyId: id })
  const openCandidate = (id: string) => vacancyId && go({ page: 'vacancies', vacancyId, candidateId: id })
  const reanalyzeStale = async () => {
    if (!vacancyId) return
    try { await api.reanalyzeVacancy(vacancyId); await refresh() } catch (e) { setError((e as Error).message) }
  }
  const duplicate = async () => {
    if (!vacancyId) return
    try { const v = await api.duplicateVacancy(vacancyId); await loadVacancies(); openVacancy(v.id); setEditOpen(true) } catch (e) { setError((e as Error).message) }
  }
  const removeVacancy = async () => {
    if (!vacancyId || !vacancy) return
    if (!confirm(`Удалить вакансию «${vacancy.title}» вместе со всеми резюме и отчётами? Отменить нельзя.`)) return
    try {
      await api.deleteVacancy(vacancyId)
      go({ page: 'vacancies' }, true)
      await loadVacancies()
    } catch (e) { setError((e as Error).message) }
  }
  const closeModal = () => go(lastWork.current)

  const showEvidence = !!detail && evOpen && !comparing

  return (
    <OwnerContext.Provider value={user.role === 'admin'}>
    <div className="shell">
      <Rail user={user} route={route} vacancyId={vacancyId} go={go}
        onNewVacancy={() => setWizard(true)} onChangePassword={onChangePassword} onLogout={onLogout} />

      <aside className="listpane" aria-label={vacancy ? 'Кандидаты' : 'Вакансии'}>
        {vacancyId && vacancy ? <>
          <div className="pane-head">
            <button className="back" onClick={() => go({ page: 'vacancies' })}>← Все вакансии</button>
            <button className="btn-link" style={{ padding: 0 }} onClick={() => openVacancy(vacancy.id)}><h2>{vacancy.title}</h2></button>
            <span className="muted small">{candidates.length} кандидатов</span>
            <button className="btn wide" disabled={uploading} onClick={pickFiles}>{uploading ? 'Загружаем…' : 'Загрузить резюме'}</button>
          </div>
          <ListFilters value={filters} onChange={setFilters} compact />
          <div className="scroll">
            <CandidateList candidates={candidates} filters={filters} current={candId}
              selected={selected} onToggle={toggleSelect} onOpen={openCandidate} />
          </div>
          {selected.length > 0 && <div className="pick-bar">
            <span className="small">Отмечено: {selected.length} из {MAX_COMPARE}</span>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <button className="btn-link small" onClick={() => setSelected([])}>Сбросить</button>
              <button className="btn primary" disabled={selected.length < 2} onClick={compareSelected}
                title={selected.length < 2 ? 'Отметьте ещё хотя бы одного кандидата' : undefined}>Сравнить</button>
            </div>
          </div>}
        </> : <>
          <div className="pane-head">
            <h2>Вакансии</h2>
            <button className="btn primary wide" onClick={() => setWizard(true)}>Новая вакансия</button>
          </div>
          <div className="scroll">
            {vacancies.length === 0 && <p className="muted pad-s">Пока нет вакансий. Создайте первую.</p>}
            <ul className="list">
              {vacancies.map((v) => (
                <li key={v.id}>
                  <button className="item" onClick={() => openVacancy(v.id)}>
                    <span className="b">{v.title}</span>
                    <span className="muted small">{v.candidates_total} резюме · {v.candidates_good} рекомендовано</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>}
        <input ref={fileInput} type="file" multiple accept=".pdf,.docx,.doc,.rtf,.odt,.txt,.zip" hidden onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
      </aside>

      <main className="main">
        {error && <div className="banner" role="alert">{error}<button className="btn-link" onClick={() => setError('')}>Скрыть</button></div>}
        <div className="main-body">
          {triaging && vacancyId ? (
            vacancy && vacancy.id === vacancyId
              ? <Triage key={vacancyId} vacancy={vacancy} candidates={candidates} filters={filters} detail={detail} candId={candId}
                  go={go} onChanged={refresh} toggleEv={toggleEv} active={activeReq} onActivate={activate} />
              : <div className="empty">Загрузка…</div>
          ) : comparing && vacancyId && compareIds ? (
            vacancy ? <CompareView ids={compareIds} requirements={vacancy.requirements} vacancyTitle={vacancy.title}
              xlsxUrl={api.matrixXlsxUrl(vacancyId, compareIds)} onOpen={openCandidate}
              onRemove={(id) => { const rest = compareIds.filter((x) => x !== id); setSelected(rest); go({ page: 'compare', vacancyId, ids: rest.length >= 2 ? rest : undefined }) }}
              onBack={() => go({ page: 'compare', vacancyId })} /> : <div className="empty">Загрузка…</div>
          ) : comparing && vacancyId ? <>
            <div className="row between" style={{ marginBottom: 16 }}>
              <h1 style={{ fontSize: 22 }}>Матрица{vacancy ? `: ${vacancy.title}` : ''}</h1>
              <div className="row no-print">
                <button className="btn primary" disabled={selected.length < 2} onClick={compareSelected}>
                  Сравнить отмеченных{selected.length ? ` · ${selected.length}` : ''}</button>
                <button className="btn" onClick={() => window.print()}>Печать или PDF</button>
                <a className="btn" href={api.matrixXlsxUrl(vacancyId)}>Скачать XLSX</a>
              </div>
            </div>
            <Compare matrix={matrix} filters={filters} selected={selected} onToggle={toggleSelect} onOpen={openCandidate} />
          </> : detail && vacancy ? <>
            {!evOpen && <div className="row no-print" style={{ justifyContent: 'flex-end', marginBottom: 8 }}>
              <button className="btn-link small" onClick={toggleEv}><span className="row"><Icon name="panel" />Показать резюме</span></button>
            </div>}
            <Report key={detail.id} cand={detail} requirements={vacancy.requirements} onChanged={refresh}
              active={activeReq} onActivate={activate}
              onDeleted={async () => { if (vacancyId) { go({ page: 'vacancies', vacancyId }, true); await loadVacancy(vacancyId) } }}
              onClose={() => vacancyId && go({ page: 'vacancies', vacancyId })} />
          </> : vacancy ? (
            <VacancyOverview vacancy={vacancy} candidates={candidates} uploading={uploading}
              onUpload={pickFiles} onEdit={() => setEditOpen(true)} onDuplicate={duplicate} onDelete={user.role === 'admin' ? removeVacancy : undefined}
              onReanalyze={reanalyzeStale} onCompare={() => go({ page: 'compare', vacancyId: vacancy.id })}
              onTriage={() => go({ page: 'triage', vacancyId: vacancy.id })} onOpenCandidate={openCandidate} />
          ) : vacancyId ? <div className="empty">Загрузка…</div>
            : <div className="stack" style={{ gap: 28 }}>
                <BudgetNotice admin={user.role === 'admin'} onOpen={() => go({ page: 'ai' })} />
                {vacancies.length > 0 && <Today onOpen={openVacancy} onTriage={(id) => go({ page: 'triage', vacancyId: id })} />}
                <VacancyCards vacancies={vacancies} onOpen={openVacancy} onNew={() => setWizard(true)} />
              </div>}
        </div>
      </main>

      {showEvidence && detail && vacancy && <EvidencePane cand={detail} order={vacancy.requirements.map((r) => r.id)}
        active={activeReq} onActivate={setActiveReq} onClose={toggleEv} />}

      {route.page === 'users' && user.role === 'admin' && <Users me={user} onClose={closeModal} />}
      {route.page === 'reports' && <Reports me={user} vacancies={vacancies} onClose={closeModal} />}
      {route.page === 'ai' && user.role === 'admin' && <AISettings onClose={closeModal} />}
      {route.page === 'settings' && <SettingsPage user={user} go={go} onChangePassword={onChangePassword} onClose={closeModal} />}
      {editOpen && vacancy && <RequirementsEditor vacancy={vacancy} onClose={() => setEditOpen(false)}
        onSaved={async () => { setEditOpen(false); await refresh(); await loadVacancies() }} />}
      {wizard && <Wizard onCancel={() => setWizard(false)} onDone={async (id) => {
        setWizard(false); await loadVacancies(); openVacancy(id)
      }} />}
    </div>
    </OwnerContext.Provider>
  )
}

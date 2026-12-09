import { useCallback, useEffect, useRef, useState } from 'react'
import { api, setUnauthorizedHandler } from './api'
import { AuthScreen, ChangePassword } from './components/Auth'
import { Users } from './components/Users'
import { Reports } from './components/Admin'
import { RequirementsEditor } from './components/RequirementsEditor'
import { Compare } from './components/Compare'
import { Report } from './components/Report'
import { Wizard } from './components/Wizard'
import { Rail } from './components/Rail'
import { EvidencePane } from './components/EvidencePane'
import { VacancyOverview, VacancyCards } from './components/VacancyOverview'
import { Icon } from './components/Icon'
import type { Candidate, CandidateDetail, Matrix, User, Vacancy, VacancySummary } from './types'
import { REC, ScoreBar } from './ui'
import { useRoute, type Route } from './router'

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  const [changing, setChanging] = useState(false)

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null))
    api.me().then(setUser).catch(() => setUser(null))
  }, [])

  if (user === undefined) return <div className="empty">Загрузка…</div>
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
  if (route.page === 'vacancies' || route.page === 'compare') lastWork.current = route
  const work = route.page === 'vacancies' || route.page === 'compare' ? route : lastWork.current
  const vacancyId = 'vacancyId' in work ? work.vacancyId ?? null : null
  const candId = work.page === 'vacancies' ? work.candidateId ?? null : null
  const comparing = work.page === 'compare'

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
          <div className="scroll">
            {candidates.length === 0 && <p className="muted pad-s">Резюме ещё не загружены.</p>}
            <ul className="list">
              {candidates.map((c) => (
                <li key={c.id}>
                  <button className={c.id === candId ? 'item on' : 'item'} aria-current={c.id === candId} onClick={() => openCandidate(c.id)}>
                    <span className="row between">
                      <span className="b">{c.display_name}</span>
                      <span className="b">{c.score !== null ? c.score : ''}</span>
                    </span>
                    {c.score !== null && <ScoreBar score={c.score} />}
                    <span className="small">
                      {c.status === 'done' && c.recommendation && <span className={REC[c.recommendation].cls + '-fg'}>{REC[c.recommendation].label}</span>}
                      {(c.status === 'uploaded' || c.status === 'processing') && <span className="muted">анализ…</span>}
                      {c.status === 'error' && <span className="tag-bad-fg">ошибка анализа</span>}
                      {c.decision && <span className="muted"> · решение принято</span>}
                      {c.stale && <span className="tag-mid-fg"> · устарел</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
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
        <input ref={fileInput} type="file" multiple accept=".pdf,.docx,.txt,.zip" hidden onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
      </aside>

      <main className="main">
        {error && <div className="banner" role="alert">{error}<button className="btn-link" onClick={() => setError('')}>Скрыть</button></div>}
        <div className="main-body">
          {comparing && vacancyId ? <>
            <div className="row between" style={{ marginBottom: 16 }}>
              <h1 style={{ fontSize: 22 }}>Сравнение{vacancy ? `: ${vacancy.title}` : ''}</h1>
              <a className="btn" href={api.matrixXlsxUrl(vacancyId)}>Скачать XLSX</a>
            </div>
            <Compare matrix={matrix} onOpen={openCandidate} />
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
              onUpload={pickFiles} onEdit={() => setEditOpen(true)} onDuplicate={duplicate} onDelete={removeVacancy}
              onReanalyze={reanalyzeStale} onCompare={() => go({ page: 'compare', vacancyId: vacancy.id })} />
          ) : vacancyId ? <div className="empty">Загрузка…</div>
            : <VacancyCards vacancies={vacancies} onOpen={openVacancy} onNew={() => setWizard(true)} />}
        </div>
      </main>

      {showEvidence && detail && vacancy && <EvidencePane cand={detail} order={vacancy.requirements.map((r) => r.id)}
        active={activeReq} onActivate={setActiveReq} onClose={toggleEv} />}

      {route.page === 'users' && user.role === 'admin' && <Users me={user} onClose={closeModal} />}
      {route.page === 'reports' && <Reports me={user} onClose={closeModal} />}
      {editOpen && vacancy && <RequirementsEditor vacancy={vacancy} onClose={() => setEditOpen(false)}
        onSaved={async () => { setEditOpen(false); await refresh(); await loadVacancies() }} />}
      {wizard && <Wizard onCancel={() => setWizard(false)} onDone={async (id) => {
        setWizard(false); await loadVacancies(); openVacancy(id)
      }} />}
    </div>
  )
}

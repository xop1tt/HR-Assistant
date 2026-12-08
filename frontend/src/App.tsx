import { useCallback, useEffect, useRef, useState } from 'react'
import { api, setUnauthorizedHandler } from './api'
import { AuthScreen, ChangePassword } from './components/Auth'
import { Users } from './components/Users'
import { Reports } from './components/Admin'
import { Settings } from './components/Settings'
import { RequirementsEditor } from './components/RequirementsEditor'
import { Compare } from './components/Compare'
import { Report } from './components/Report'
import { Wizard } from './components/Wizard'
import type { Candidate, CandidateDetail, Matrix, User, Vacancy, VacancySummary } from './types'
import { REC, ScoreBar } from './ui'

type View = 'work' | 'compare'

const SOURCE_URL = 'https://github.com/xop1tt/HR-Assistant'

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

function Workspace({ user, onLogout, onChangePassword }: { user: User; onLogout: () => void; onChangePassword: () => void }) {
  const [usersOpen, setUsersOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [reportsOpen, setReportsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [vacancies, setVacancies] = useState<VacancySummary[]>([])
  const [vacancyId, setVacancyId] = useState<string | null>(null)
  const [vacancy, setVacancy] = useState<Vacancy | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [candId, setCandId] = useState<string | null>(null)
  const [detail, setDetail] = useState<CandidateDetail | null>(null)
  const [matrix, setMatrix] = useState<Matrix | null>(null)
  const [view, setView] = useState<View>('work')
  const [wizard, setWizard] = useState(false)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const loadVacancies = useCallback(async () => {
    try {
      const list = await api.vacancies()
      setVacancies(list)
      setVacancyId((cur) => cur ?? list[0]?.id ?? null)
    } catch (e) { setError((e as Error).message) }
  }, [])

  const loadVacancy = useCallback(async (id: string) => {
    const [v, c] = await Promise.all([api.vacancy(id), api.candidates(id)])
    setVacancy(v)
    setCandidates(c)
  }, [])

  const loadDetail = useCallback(async (id: string) => setDetail(await api.candidate(id)), [])

  useEffect(() => { loadVacancies() }, [loadVacancies])
  useEffect(() => {
    setDetail(null); setCandId(null); setMatrix(null)
    if (vacancyId) loadVacancy(vacancyId).catch((e) => setError(e.message))
  }, [vacancyId, loadVacancy])
  useEffect(() => { if (candId) loadDetail(candId).catch((e) => setError(e.message)) }, [candId, loadDetail])
  useEffect(() => {
    if (view === 'compare' && vacancyId) api.matrix(vacancyId).then(setMatrix).catch((e) => setError(e.message))
  }, [view, vacancyId, candidates])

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

  const openFromCompare = (id: string) => { setCandId(id); setView('work') }
  const staleCount = candidates.filter((c) => c.stale).length
  const reanalyzeStale = async () => {
    if (!vacancyId) return
    try { await api.reanalyzeVacancy(vacancyId); await refresh() } catch (e) { setError((e as Error).message) }
  }
  const duplicate = async () => {
    if (!vacancyId) return
    try { const v = await api.duplicateVacancy(vacancyId); await loadVacancies(); setVacancyId(v.id); setEditOpen(true) } catch (e) { setError((e as Error).message) }
  }
  const removeVacancy = async () => {
    if (!vacancyId || !vacancy) return
    if (!confirm(`Удалить вакансию «${vacancy.title}» вместе со всеми резюме и отчётами? Отменить нельзя.`)) return
    try {
      await api.deleteVacancy(vacancyId)
      setVacancyId(null); setVacancy(null); setCandidates([])
      const list = await api.vacancies(); setVacancies(list); setVacancyId(list[0]?.id ?? null)
    } catch (e) { setError((e as Error).message) }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">AI-ассистент рекрутера</div>
        <nav className="views" role="tablist" aria-label="Режим">
          <button role="tab" aria-selected={view === 'work'} className={view === 'work' ? 'tab on' : 'tab'} onClick={() => setView('work')}>Рабочее место</button>
          <button role="tab" aria-selected={view === 'compare'} className={view === 'compare' ? 'tab on' : 'tab'} onClick={() => setView('compare')} disabled={!vacancyId}>Сравнение</button>
        </nav>
        <button className="btn primary" onClick={() => setWizard(true)}>Новая вакансия</button>
        <div className="menu" onKeyDown={(e) => { if (e.key === 'Escape') setMenuOpen(false) }}>
          <button className="menu-btn" aria-haspopup="true" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>{user.name || user.email}</button>
          {menuOpen && <div className="menu-list" onClick={() => setMenuOpen(false)}>
            <div className="muted small pad-s">{user.organization_name} · {user.role === 'admin' ? 'администратор' : 'рекрутер'}</div>
            {user.role === 'admin' && <button className="menu-item" onClick={() => setUsersOpen(true)}>Пользователи</button>}
            <button className="menu-item" onClick={() => setReportsOpen(true)}>{user.role === 'admin' ? 'Отчёты, журнал и настройки' : 'Отчёты'}</button>
            {user.role === 'admin' && <button className="menu-item" onClick={() => setSettingsOpen(true)}>Настройки программы</button>}
            <button className="menu-item" onClick={onChangePassword}>Сменить пароль</button>
            <a className="menu-item" href={SOURCE_URL} target="_blank" rel="noreferrer">Исходный код (AGPL-3.0)</a>
            <button className="menu-item" onClick={onLogout}>Выйти</button>
          </div>}
        </div>
      </header>

      {error && <div className="banner" role="alert">{error}<button className="btn-link" onClick={() => setError('')}>Скрыть</button></div>}

      <div className={view === 'work' ? 'workspace' : 'workspace compare-mode'}>
        <aside className="col vacancies" aria-label="Вакансии">
          <h2 className="col-title">Вакансии</h2>
          {vacancies.length === 0 && <p className="muted pad-s">Пока нет вакансий. Создайте первую.</p>}
          <ul className="list">
            {vacancies.map((v) => (
              <li key={v.id}>
                <button className={v.id === vacancyId ? 'item on' : 'item'} onClick={() => setVacancyId(v.id)}>
                  <span className="b">{v.title}</span>
                  <span className="muted small">{v.candidates_total} резюме · {v.candidates_good} рекомендовано</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        {view === 'work' ? <>
          <section className="col candidates" aria-label="Кандидаты">
            <div className="col-title row">
              <h2>{vacancy?.title ?? 'Кандидаты'}</h2>
            </div>
            {vacancy && <>
              <details className="reqs pad-s">
                <summary>Требования: {vacancy.requirements.length}</summary>
                <ul>{vacancy.requirements.map((r) => <li key={r.id}>{r.text} <span className="muted small">· {r.kind === 'must' ? 'обязательное' : 'желательное'}</span></li>)}</ul>
              </details>
              <div className="row pad-s">
                <button className="btn-link small" onClick={() => setEditOpen(true)}>Изменить требования</button>
                <button className="btn-link small" onClick={duplicate}>Создать копию</button>
                <button className="btn-link small danger-link" onClick={removeVacancy}>Удалить вакансию</button>
              </div>
              {staleCount > 0 && (
                <div className="stale-box pad-s">
                  У {staleCount} кандидатов анализ сделан по старым требованиям.
                  <button className="btn-link" onClick={reanalyzeStale}>Пересчитать</button>
                </div>
              )}
              <div className="pad-s">
                <button className="btn wide" disabled={uploading} onClick={() => fileInput.current?.click()}>{uploading ? 'Загружаем…' : 'Загрузить резюме'}</button>
                <input ref={fileInput} type="file" multiple accept=".pdf,.docx,.txt" hidden onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
              </div>
            </>}
            {vacancy && candidates.length === 0 && <p className="muted pad-s">Резюме ещё не загружены.</p>}
            <ul className="list">
              {candidates.map((c) => (
                <li key={c.id}>
                  <button className={c.id === candId ? 'item on' : 'item'} onClick={() => setCandId(c.id)}>
                    <span className="row between">
                      <span className="b">{c.display_name}</span>
                      <span className="b">{c.score !== null ? `${c.score}%` : ''}</span>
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
          </section>

          <main className="col report-col">
            {detail && vacancy
              ? <Report key={detail.id} cand={detail} requirements={vacancy.requirements} onChanged={refresh}
                  onDeleted={async () => { setCandId(null); setDetail(null); if (vacancyId) await loadVacancy(vacancyId) }}
                  onClose={() => { setCandId(null); setDetail(null) }} />
              : <div className="empty">{vacancy ? 'Выберите кандидата, чтобы открыть отчёт.' : 'Выберите или создайте вакансию.'}</div>}
          </main>
        </> : (
          <main className="col compare-col">
            {vacancyId && <div className="row" style={{ marginBottom: 12 }}><a className="btn" href={api.matrixXlsxUrl(vacancyId)}>Скачать XLSX</a></div>}
            <Compare matrix={matrix} onOpen={openFromCompare} />
          </main>
        )}
      </div>

      {usersOpen && <Users me={user} onClose={() => setUsersOpen(false)} />}
      {reportsOpen && <Reports me={user} onClose={() => setReportsOpen(false)} />}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      {editOpen && vacancy && <RequirementsEditor vacancy={vacancy} onClose={() => setEditOpen(false)}
        onSaved={async () => { setEditOpen(false); await refresh(); await loadVacancies() }} />}
      {wizard && <Wizard onCancel={() => setWizard(false)} onDone={async (id) => {
        setWizard(false); setView('work'); await loadVacancies(); setVacancyId(id)
      }} />}
    </div>
  )
}

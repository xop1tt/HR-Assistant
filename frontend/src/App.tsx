import { inBackground } from './inBackground'
import { tr } from './i18n'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, setUnauthorizedHandler } from './api'
import { AuthScreen, ChangePassword, InviteScreen } from './components/Auth'
import { FirstRun } from './components/Account'
import { BudgetNotice } from './components/AISettings'
import { SettingsModal } from './components/Settings'
import { Reports } from './components/Admin'
import { RequirementsEditor } from './components/RequirementsEditor'
import { Compare } from './components/Compare'
import { CompareView } from './components/CompareView'
import { ListFilters } from './components/ListFilters'
import { TodayPage } from './components/Today'
import { VacanciesPage } from './components/Vacancies'
import { CandidatesPage } from './components/Candidates'
import { CandidateTable } from './components/CandidateTable'
import { Triage } from './components/Triage'
import { DEFAULT_FILTERS, type Filters } from './listing'
import { Report } from './components/Report'
import { Wizard } from './components/Wizard'
import { Rail } from './components/Rail'
import { ResetScreen } from './components/Recovery'
import { Notifications, SearchBox, TopBar, type Crumb } from './components/TopBar'
import { AppFrame, TitleBar } from './components/TitleBar'
import { EvidencePane } from './components/EvidencePane'
import { VacancyOverview } from './components/VacancyOverview'
import { VacancyPage } from './components/VacancyPage'
import { Icon } from './components/Icon'
import { SourceSearch, useSourceLoginReturn } from './components/ResumeSources'
import { CrashPrompt } from './components/Crash'
import { Backdrop, PrefsProvider, usePrefs } from './components/Appearance'
import { OverlayProvider, useConfirm, useToast } from './components/Overlay'
import type { Candidate, CandidateDetail, Matrix, User, Vacancy, VacancySummary } from './types'
import { isDesktop, onDesktopOpen } from './desktop'

import { MAX_COMPARE, canLeave, parseRoute, useRoute, type Route } from './router'
import { LocalContext, OwnerContext, candName } from './ui'
import { noop } from './noop'


export default function App() {
  const [user, setUser] = useState<User | null | 'loading'>('loading')
  const [changing, setChanging] = useState(false)
  // Почему пришлось войти снова (например, выход при бездействии): показываем на экране входа.
  const [notice, setNotice] = useState('')

  useEffect(() => {
    setUnauthorizedHandler((message) => { setNotice(message); setUser(null) })
    api.me().then(setUser).catch(() => setUser(null))
  }, [])

  if (user === 'loading') return <AppFrame><div className="empty">{tr('Загрузка…')}</div></AppFrame>
  const inviteToken = /^#\/invite\/([\w-]+)/.exec(location.hash)?.[1]
  if (user === null && inviteToken) return <AppFrame><InviteScreen token={inviteToken} onSignedIn={setUser} /></AppFrame>
  const resetToken = /^#\/reset\/([\w-]+)/.exec(location.hash)?.[1]
  // Ссылку для нового пароля открыли, не выходя из программы: она важнее открытого входа, иначе её не заметить.
  if (resetToken) return <AppFrame><ResetScreen token={resetToken} onSignedIn={setUser} /></AppFrame>
  if (user === null) return <AppFrame><AuthScreen notice={notice} onSignedIn={(u) => { setNotice(''); setUser(u) }} /></AppFrame>
  // Первый запуск программы на этом компьютере (или обновление со старой версии без входа).
  if (user.setup_required) {
    return <AppFrame><FirstRun user={user} onDone={(u, openAi) => { if (openAi) location.hash = '#/settings/ai'; setUser(u) }} /></AppFrame>
  }
  if (user.must_change_password || changing) {
    return <AppFrame><ChangePassword forced={user.must_change_password} expired={user.password_expired} rules={user.password_rules}
      onCancel={user.must_change_password ? undefined : () => setChanging(false)}
      onDone={async () => { setChanging(false); setUser(await api.me()) }} /></AppFrame>
  }
  // Настройки внешнего вида хранятся на сервере у пользователя, поэтому подключаем их после входа.
  return (
    <PrefsProvider key={user.id}>
      <OverlayProvider>
        <Backdrop />
        <CrashPrompt />
        <Workspace user={user} onUser={setUser} onChangePassword={() => { if (canLeave()) setChanging(true) }}
          onLogout={async () => { await api.logout().catch(noop); setUser(null) }} />
      </OverlayProvider>
    </PrefsProvider>
  )
}

// Настройки открываются из меню программы («Настройки…», «Проверить обновления») и по Ctrl+запятая
// (раньше сочетание было у системного меню окна).
function useSettingsShortcuts(go: (r: Route) => void) {
  useEffect(() => onDesktopOpen((section) => go(parseRoute(`#/settings/${section}`))), [go])
  useEffect(() => {
    if (!isDesktop()) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && e.code === 'Comma') { e.preventDefault(); go({ page: 'settings' }) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])
}

// Хлебные крошки над страницей. У «Сегодня», «Вакансий», «Кандидатов» и «Отчётов» их нет: крошка повторяла бы заголовок. Пока вакансия или кандидат загружаются, на их месте «…».
function breadcrumbs(route: Route, vacancy: Vacancy | null, detail: CandidateDetail | null): Crumb[] {
  const root: Crumb = { label: tr('Вакансии'), to: { page: 'vacancies' } }
  const title = vacancy?.title ?? '…'
  const inVacancy = (vacancyId: string, last: string): Crumb[] =>
    [root, { label: title, to: { page: 'vacancies', vacancyId } }, { label: last }]
  switch (route.page) {
    case 'settings': return [{ label: tr('Настройки') }]
    case 'triage': return inVacancy(route.vacancyId, tr('Разбор по одному'))
    case 'compare': return inVacancy(route.vacancyId, route.ids ? tr('Сравнение') : tr('Матрица'))
    case 'vacancies':
      if (!route.vacancyId) return []
      if (route.candidateId) return inVacancy(route.vacancyId, detail ? candName(detail) : '…')
      return [root, { label: title }]
    default: return []
  }
}

// Данные рабочего экрана: список вакансий, открытая вакансия с кандидатами и досье открытого кандидата.
function useWorkspaceData(vacancyId: string | null, candId: string | null, fail: (e: unknown) => void) {
  const [vacancies, setVacancies] = useState<VacancySummary[]>([])
  const [vacancy, setVacancy] = useState<Vacancy | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [detail, setDetail] = useState<CandidateDetail | null>(null)

  const loadVacancies = useCallback(async () => {
    try { setVacancies(await api.vacancies()) } catch (e) { fail(e) }
  }, [fail])
  const loadVacancy = useCallback(async (id: string) => {
    const [v, c] = await Promise.all([api.vacancy(id), api.candidates(id)])
    setVacancy(v)
    setCandidates(c)
  }, [])
  const loadDetail = useCallback(async (id: string) => setDetail(await api.candidate(id)), [])
  const refresh = useCallback(async () => {
    if (vacancyId) await loadVacancy(vacancyId)
    if (candId) await loadDetail(candId)
  }, [vacancyId, candId, loadVacancy, loadDetail])

  useEffect(() => {
    if (!vacancyId) { setVacancy(null); setCandidates([]); return }
    loadVacancy(vacancyId).catch(fail)
  }, [vacancyId, loadVacancy, fail])
  useEffect(() => {
    if (!candId) { setDetail(null); return }
    loadDetail(candId).catch(fail)
  }, [candId, loadDetail, fail])

  // Пока идёт анализ, обновляем список раз в 2 секунды.
  const pending = candidates.some((c) => c.status === 'uploaded' || c.status === 'processing')
  useEffect(() => {
    if (!pending || !vacancyId) return undefined
    const timer = setInterval(() => { refresh().catch(() => { /* следующая попытка через 2 секунды */ }) }, 2000)
    return () => clearInterval(timer)
  }, [pending, vacancyId, refresh])
  // Список вакансий со счётчиками нужен при входе и каждый раз, когда анализ начался или закончился.
  useEffect(() => { if (!pending) loadVacancies() }, [pending, loadVacancies])

  return { vacancies, vacancy, candidates, detail, pending, loadVacancies, loadVacancy, refresh }
}

function MatrixPage({ title, xlsxUrl, chosen, onCompare, children }: {
  title: string; xlsxUrl: string; chosen: number; onCompare: () => void; children: ReactNode
}) {
  return (
    <div className="page">
      <div className="page-title">
        <div><h1>{tr('Матрица требований')}</h1><div className="sub">{title}</div></div>
        <div className="page-actions no-print">
          <button className="btn primary" disabled={chosen < 2} onClick={onCompare}>
            {tr`Сравнить отмеченных${chosen ? ` · ${chosen}` : ''}`}</button>
          <button className="btn" onClick={() => window.print()}>{tr('Печать или PDF')}</button>
          <a className="btn" href={xlsxUrl}><Icon name="download" />Excel</a>
        </div>
      </div>
      {children}
    </div>
  )
}

// Что открыто на странице: вакансия, кандидат, сравнение, вкладка.
function partsOf(route: Route) {
  const vacancyId = 'vacancyId' in route ? route.vacancyId ?? null : null
  const candId = route.page === 'vacancies' || route.page === 'triage' ? route.candidateId ?? null : null
  const comparing = route.page === 'compare'
  const compareIds = route.page === 'compare' && route.ids ? route.ids : null
  const tab = route.page === 'vacancies' ? route.tab ?? 'candidates' : 'candidates'
  return { vacancyId, candId, comparing, compareIds, tab }
}

/** Для всех экранов: права владельца, режим «на этом компьютере», рамка окна с заголовком. */
function Frame({ admin, local, bar, children }: { admin: boolean; local: boolean; bar: ReactNode; children: ReactNode }) {
  return (
    <OwnerContext.Provider value={admin}>
      <LocalContext.Provider value={local}>
        <AppFrame bar={bar}>{children}</AppFrame>
      </LocalContext.Provider>
    </OwnerContext.Provider>
  )
}

// Содержимое страницы и панель резюме рядом. Пока открыты настройки, страница под ними не отвечает на клавиатуру.
function PageFrame({ bar, inert, evidence, children }: { bar: ReactNode; inert: boolean; evidence: ReactNode; children: ReactNode }) {
  return (
    <div className="frame">
      {bar}
      <div className="frame-body">
        <main className="main" id="main" inert={inert || undefined}><div className="main-body">{children}</div></main>
        {evidence}
      </div>
    </div>
  )
}

function Workspace({ user, onUser, onLogout, onChangePassword }: {
  user: User; onUser: (u: User) => void; onLogout: () => void; onChangePassword: () => void
}) {
  const [current, go] = useRoute()
  // Настройки открываются окном поверх того, что было на экране: под ним остаётся последняя страница.
  const lastPage = useRef<Route>({ page: 'today' })
  if (current.page !== 'settings') lastPage.current = current
  const settings = current.page === 'settings' ? current : null
  const route = lastPage.current
  const closeSettings = useCallback(() => go(lastPage.current), [go])
  useSettingsShortcuts(go)
  const { prefs, setUI } = usePrefs()
  const ask = useConfirm()
  const toast = useToast()
  const admin = user.role === 'admin'

  const { vacancyId, candId, comparing, compareIds, tab } = partsOf(route)

  const [editOpen, setEditOpen] = useState(false)
  const [matrix, setMatrix] = useState<Matrix | null>(null)
  const [wizard, setWizard] = useState(false)
  const [sourcing, setSourcing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [activeReq, setActiveReq] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS)
  const [selected, setSelected] = useState<string[]>([])
  const evOpen = prefs.ui.evidence_open
  const fail = useCallback((e: unknown) => toast((e as Error).message || tr('Не удалось выполнить действие'), 'error'), [toast])
  const { vacancies, vacancy, candidates, detail, pending, loadVacancies, loadVacancy, refresh } = useWorkspaceData(vacancyId, candId, fail)
  // Возврат с hh.ru или SuperJob после входа работодателя.
  useSourceLoginReturn(go)
  useEffect(() => { setSourcing(false) }, [vacancyId])

  const toggleSelect = (id: string) => setSelected((s) =>
    s.includes(id) ? s.filter((x) => x !== id) : s.length >= MAX_COMPARE ? s : [...s, id])
  const compareSelected = () => vacancyId && selected.length >= 2 && go({ page: 'compare', vacancyId, ids: selected })
  // Отметки живут в пределах вакансии; при открытии ссылки на сравнение отмечаем его участников.
  useEffect(() => { setSelected([]); setFilters(DEFAULT_FILTERS) }, [vacancyId])
  const idsKey = compareIds?.join(',') ?? ''
  useEffect(() => { if (idsKey) setSelected(idsKey.split(',')) }, [idsKey])

  const activate = (id: string | null) => {
    setActiveReq(id)
    if (id && !evOpen) setUI({ evidence_open: true })
  }
  const toggleEv = () => setUI({ evidence_open: !evOpen })

  useEffect(() => { setMatrix(null) }, [vacancyId])
  useEffect(() => { setActiveReq(null) }, [candId])
  // Матрица нужна сравнению и колонке «Покрытие» в таблице кандидатов.
  const onTable = route.page === 'vacancies' && Boolean(vacancyId) && !candId && tab === 'candidates'
  useEffect(() => {
    if ((comparing || onTable) && vacancyId) api.matrix(vacancyId).then(setMatrix).catch(fail)
  }, [comparing, onTable, vacancyId, candidates, fail])

  const upload = async (files: FileList | null) => {
    if (!files?.length || !vacancyId) return
    setUploading(true)
    try {
      const result = await api.upload(vacancyId, Array.from(files))
      const ok = files.length - result.errors.length
      if (result.errors.length) toast(tr('Не загружены: ') + result.errors.map((e) => `${e.file_name} (${e.error})`).join('; '), 'error')
      if (ok > 0) toast(tr`Загружено резюме: ${ok}. Анализ начался.`)
      await loadVacancy(vacancyId)
    } catch (e) { fail(e) } finally { setUploading(false) }
  }
  const pickFiles = () => fileInput.current?.click()

  const openVacancy = (id: string) => go({ page: 'vacancies', vacancyId: id })
  const openCandidate = (id: string) => vacancyId && go({ page: 'vacancies', vacancyId, candidateId: id })
  const reanalyzeStale = async () => {
    if (!vacancyId) return
    try { await api.reanalyzeVacancy(vacancyId); await refresh(); toast(tr('Пересчёт запущен')) } catch (e) { fail(e) }
  }
  const duplicate = async (id: string) => {
    try {
      const copy = await api.duplicateVacancy(id)
      await loadVacancies(); openVacancy(copy.id); setEditOpen(true)
      toast(tr('Копия вакансии создана, проверьте требования'))
    } catch (e) { fail(e) }
  }
  const removeVacancy = async (id: string, title: string) => {
    const yes = await ask({
      title: tr`Удалить вакансию «${title}»?`,
      text: tr('Вместе с ней удалятся все загруженные резюме и отчёты. Отменить это нельзя.'),
      ok: tr('Удалить вакансию'), danger: true,
    })
    if (!yes) return
    try {
      await api.deleteVacancy(id)
      if (vacancyId === id) go({ page: 'vacancies' }, true)
      await loadVacancies()
      toast(tr('Вакансия удалена'))
    } catch (e) { fail(e) }
  }

  const crumbs = breadcrumbs(route, vacancy, detail)
  const showEvidence = Boolean(detail) && evOpen && !comparing
  const totalCandidates = vacancies.reduce((n, v) => n + v.candidates_total, 0)

  // Открытая вакансия, когда она уже загружена: при переходе между вакансиями на миг остаётся прежняя.
  const opened = vacancy?.id === vacancyId ? vacancy : null
  const vacancyPage = opened && (
    <VacancyPage vacancy={opened} candidates={candidates} tab={tab} pending={pending} uploading={uploading} admin={admin} go={go}
      onUpload={pickFiles} onFind={() => setSourcing(true)} onEdit={() => setEditOpen(true)} onReanalyze={reanalyzeStale}
      onDuplicate={() => duplicate(opened.id)} onDelete={() => removeVacancy(opened.id, opened.title)}>
      {tab === 'candidates'
        ? <CandidateTable candidates={candidates} requirements={opened.requirements} matrix={matrix}
            filters={filters} onFilters={setFilters} selected={selected} onSelected={setSelected}
            onOpen={openCandidate} onCompare={(ids) => go({ page: 'compare', vacancyId: opened.id, ids })}
            onChanged={refresh} onUpload={pickFiles} onFind={() => setSourcing(true)} />
        : <VacancyOverview vacancy={opened} candidates={candidates} uploading={uploading}
            onUpload={pickFiles} onEdit={() => setEditOpen(true)} onReanalyze={reanalyzeStale} onOpenCandidate={openCandidate} />}
    </VacancyPage>
  )

  const loading = <div className="empty">{tr('Загрузка…')}</div>
  const toggleRail = () => setUI({ rail_collapsed: !prefs.ui.rail_collapsed })
  const topbar = <TopBar crumbs={crumbs} go={go} />
  const titlebar = <TitleBar rail={{ hidden: prefs.ui.rail_collapsed, toggle: toggleRail }} end={<Notifications go={go} admin={admin} />}>
    <SearchBox user={user} vacancies={vacancies} go={go} onNewVacancy={() => setWizard(true)} onChangePassword={onChangePassword} />
  </TitleBar>

  const body = (() => {
    switch (route.page) {
      case 'candidates':
        return <CandidatesPage vacancies={vacancies} go={go} />
      case 'reports':
        return <Reports me={user} vacancies={vacancies} onOpenData={() => go({ page: 'settings', section: 'data' })} />
      case 'settings':
        return null
      case 'triage':
        return opened
          ? <Triage key={opened.id} vacancy={opened} candidates={candidates} filters={filters} detail={detail} candId={candId}
              go={go} onChanged={refresh} toggleEv={toggleEv} active={activeReq} onActivate={activate} />
          : loading
      case 'compare':
        if (!vacancy || !vacancyId) return loading
        if (compareIds) {
          return <CompareView ids={compareIds} requirements={vacancy.requirements} vacancyTitle={vacancy.title}
            xlsxUrl={api.matrixXlsxUrl(vacancyId, compareIds)} onOpen={openCandidate}
            onRemove={(id) => { const rest = compareIds.filter((x) => x !== id); setSelected(rest); go({ page: 'compare', vacancyId, ids: rest.length >= 2 ? rest : undefined }) }}
            onBack={() => go({ page: 'compare', vacancyId })} />
        }
        return <MatrixPage title={vacancy.title} xlsxUrl={api.matrixXlsxUrl(vacancyId)} chosen={selected.length} onCompare={compareSelected}>
          <div className="toolbar no-print"><ListFilters value={filters} onChange={setFilters} compact /></div>
          <Compare matrix={matrix} filters={filters} selected={selected} onToggle={toggleSelect} onOpen={openCandidate} />
        </MatrixPage>
      case 'vacancies':
        if (!vacancyId) {
          return <VacanciesPage vacancies={vacancies} admin={admin} go={go} onNew={() => setWizard(true)}
            onDuplicate={duplicate} onDelete={(v) => removeVacancy(v.id, v.title)} />
        }
        if (candId) {
          return detail && vacancy && detail.id === candId ? <>
            {!evOpen && <div className="row no-print" style={{ justifyContent: 'flex-end', marginBottom: 8 }}>
              <button className="btn ghost sm" onClick={toggleEv}><Icon name="panel" />{tr('Показать резюме')}</button>
            </div>}
            <Report key={detail.id} cand={detail} requirements={vacancy.requirements} onChanged={refresh}
              active={activeReq} onActivate={activate}
              onDeleted={async () => { go({ page: 'vacancies', vacancyId }, true); await loadVacancy(vacancyId) }}
              onClose={() => go({ page: 'vacancies', vacancyId })} />
          </> : loading
        }
        return vacancyPage || loading
      default:
        return <TodayPage user={user} vacancies={vacancies} go={go} onNew={() => setWizard(true)} />
    }
  })()

  const evidence = showEvidence && detail && vacancy && <EvidencePane cand={detail} order={vacancy.requirements.map((r) => r.id)}
    active={activeReq} onActivate={setActiveReq} onClose={toggleEv} />
  return (
    <Frame admin={admin} local={Boolean(user.local_mode)} bar={titlebar}>
    <div className={prefs.ui.rail_collapsed ? 'shell rail-collapsed' : 'shell'}>
      <div className="shell-row">
        <Rail user={user} route={route} vacancyId={vacancyId} go={go}
          counts={{ vacancies: vacancies.length, candidates: totalCandidates }}
          collapsed={prefs.ui.rail_collapsed}
          onLogout={onLogout} />
        <PageFrame bar={topbar} inert={Boolean(settings)} evidence={evidence}>
          {vacancyId && <BudgetNotice admin={admin} go={go} />}
          {body}
        </PageFrame>
      </div>
      {settings && <SettingsModal user={user} section={settings.section} focus={settings.focus} go={go} onClose={closeSettings}
        onChangePassword={onChangePassword} onSignedOut={onLogout} onUser={onUser} />}
      <input ref={fileInput} type="file" multiple accept=".pdf,.docx,.doc,.rtf,.odt,.txt,.zip" hidden
        onChange={(e) => { inBackground(upload(e.target.files)); e.target.value = '' }} />

      {editOpen && opened && <RequirementsEditor vacancy={opened} onClose={() => setEditOpen(false)}
        onSaved={async () => { setEditOpen(false); await refresh(); await loadVacancies(); toast(tr('Требования сохранены')) }} />}
      {sourcing && opened && <SourceSearch vacancy={opened} admin={admin} onClose={() => setSourcing(false)}
        onImported={() => { loadVacancy(opened.id).catch(fail) }} />}
      {wizard && <Wizard onCancel={() => setWizard(false)} onDone={async (id) => {
        setWizard(false); await loadVacancies(); openVacancy(id)
      }} />}
    </div>
    </Frame>
  )
}

import { tr } from './i18n'
import type { AuthConfig, SecurityPolicy, AIBudget, AICatalog, AIModels, AIQuickConnectIn, AIQuickConnectOut, Analytics, AIProvider, AIProviderIn, AISettings, AIUsage, AIPricing, AnalysisVersion, AuditEvent, Candidate, CandidateDetail, ChatMessage, CandidateListItem, Decision, HistoryEvent, Invite, InviteInfo, Matrix, Metrics, Prefs, QueueItem, RecoveryResult, RejectReason, RequirementIn, ResetInfo, Today, TransferProgress, VacancyPoolSummary, UploadResult, User, Vacancy, VacancySummary, ResumeSource, ResumeSourceIn, SourceBrief, SourceCatalog, SourceContact, SourceSearchIn, SourceSearchPage, TwoFactorSetup, TwoFactorStatus } from './types'
import { addCrash } from './crash'
import { noop } from './noop'

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

/** Пароль верный, но включён двухфакторный вход: нужен код (backend/app/api/second_factor.py). */
export const CODE_REQUIRED = 428

let onUnauthorized: (message: string) => void = noop
export const setUnauthorizedHandler = (fn: (message: string) => void) => { onUnauthorized = fn }

// Когда человек последний раз что-то делал в интерфейсе. Сервер завершает сессию после простоя
// (политика организации), а фоновые обновления экрана не должны считаться действием человека.
let lastActivity = Date.now()
if (typeof window !== 'undefined') {
  const touch = () => { lastActivity = Date.now() }
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, touch, { passive: true, capture: true })
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('X-Requested-With', 'hra') // защита от CSRF, сервер отклоняет запросы без него
  headers.set('X-HRA-Idle', String(Math.max(0, Math.floor((Date.now() - lastActivity) / 1000))))
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: 'same-origin' })
  let msg = tr`Ошибка ${res.status}`
  if (!res.ok) {
    try {
      const body = await res.json()
      if (typeof body.detail === 'string') msg = body.detail
      if (body.crash) addCrash(body.crash)
    } catch { /* ответ без JSON */ }
  }
  if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized(msg)
  if (!res.ok) throw new ApiError(msg, res.status)
  return res.status === 204 ? (undefined as T) : res.json()
}

const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

export const api = {
  authConfig: () => req<AuthConfig>('/auth/config'),
  me: () => req<User>('/auth/me'),
  login: (email: string, password: string, remember = false, code = '') =>
    req<User>('/auth/login', json('POST', { email, password, remember, ...(code && { code }) })),
  // Двухфакторный вход: изменения подтверждаются паролем, а если он уже включён — ещё и кодом.
  twoFactor: () => req<TwoFactorStatus>('/auth/2fa'),
  setupTwoFactor: (password: string, code: string) => req<TwoFactorSetup>('/auth/2fa/setup', json('POST', { password, code })),
  enableTwoFactor: (code: string) => req<{ backup_codes: string[] }>('/auth/2fa/enable', json('POST', { code })),
  disableTwoFactor: (password: string, code: string) => req<TwoFactorStatus>('/auth/2fa/disable', json('POST', { password, code })),
  newBackupCodes: (password: string, code: string) => req<{ backup_codes: string[] }>('/auth/2fa/backup-codes', json('POST', { password, code })),
  // «Не могу войти» на сервере: письмо или заявка владельцу, новый пароль по одноразовой ссылке.
  forgot: (body: { email: string; way: 'email' | 'owner'; lost_second_step: boolean }) => req<{ ok: boolean }>('/auth/forgot', json('POST', body)),
  resetInfo: (token: string) => req<ResetInfo>('/auth/reset-info', json('POST', { token })),
  resetPassword: (body: { token: string; new_password: string; code?: string }) => req<User>('/auth/reset', json('POST', body)),
  localReset: (body: { token: string; new_password: string; code?: string; drop_second_step: boolean }) => req<RecoveryResult>('/auth/local/reset', json('POST', body)),
  issueResetLink: (id: string, reset_second_step: boolean) => req<{ token: string; expires_at: string }>(`/users/${id}/reset-link`, json('POST', { reset_second_step })),
  declineAccess: (id: string) => req<undefined>(`/users/${id}/access-request`, { method: 'DELETE' }),
  resetTwoFactor: (id: string) => req<User>(`/users/${id}/2fa/reset`, { method: 'POST' }),
  // Режим «на этом компьютере»: мастер первого запуска, код восстановления, забытый пароль.
  localSetup: (body: { login: string; name: string; password: string }) => req<RecoveryResult>('/auth/local/setup', json('POST', body)),
  recover: (body: { login: string; recovery_code: string; new_password: string; code?: string }) => req<RecoveryResult>('/auth/recover', json('POST', body)),
  newRecoveryCode: (password: string) => req<RecoveryResult>('/auth/recovery-code', json('POST', { password })),
  updateMe: (body: { name?: string; login?: string; current_password?: string }) => req<User>('/auth/me', json('PATCH', body)),
  uploadAvatar: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<{ avatar_version: number }>('/me/avatar', { method: 'PUT', body: fd })
  },
  deleteAvatar: () => req<{ avatar_version: number }>('/me/avatar', { method: 'DELETE' }),
  avatarUrl: (version: number) => `/api/me/avatar?v=${version}`,
  register: (body: { organization: string; name: string; email: string; password: string; setup_token?: string }) => req<User>('/auth/register', json('POST', body)),
  // Сотрудник регистрируется сам, если владелец включил это в «Безопасности». При «с одобрением» входа нет до одобрения.
  join: (body: { name: string; email: string; password: string }) =>
    req<{ pending: boolean; organization_name: string; user: User | null }>('/auth/join', json('POST', body)),
  approveSignup: (id: string) => req<User>(`/users/${id}/approve`, { method: 'POST' }),
  rejectSignup: (id: string) => req<undefined>(`/users/${id}/signup`, { method: 'DELETE' }),
  logout: () => req<undefined>('/auth/logout', { method: 'POST' }),
  changePassword: (current_password: string, new_password: string) => req<undefined>('/auth/password', json('POST', { current_password, new_password })),
  users: () => req<User[]>('/users'),
  createUser: (body: { email: string; name: string; role: 'admin' | 'recruiter'; temporary_password: string }) => req<User>('/users', json('POST', body)),
  transferStatus: () => req<TransferProgress>('/transfer'),
  startTransfer: (body: { server_url: string; email: string; password: string; code?: string }) => req<TransferProgress>('/transfer', json('POST', body)),
  invites: () => req<Invite[]>('/users/invites'),
  createInvite: (body: { role: 'admin' | 'recruiter'; email?: string }) => req<Invite>('/users/invites', json('POST', body)),
  revokeInvite: (id: string) => req<undefined>(`/users/invites/${id}`, { method: 'DELETE' }),
  // Токен приглашения — в теле запроса: адреса запросов попадают в журналы сервера.
  inviteInfo: (token: string) => req<InviteInfo>('/auth/invite-info', json('POST', { token })),
  acceptInvite: (token: string, body: { name: string; email: string; password: string }) => req<User>('/auth/invite-accept', json('POST', { ...body, token })),
  updateUser: (id: string, body: Partial<{ name: string; role: 'admin' | 'recruiter'; is_active: boolean }>) => req<User>(`/users/${id}`, json('PATCH', body)),
  vacancies: () => req<VacancySummary[]>('/vacancies'),
  vacancy: (id: string) => req<Vacancy>(`/vacancies/${id}`),
  extract: (description: string) => req<{ requirements: RequirementIn[] }>('/vacancies/extract-requirements', json('POST', { description })),
  createVacancy: (body: { title: string; description: string; requirements: RequirementIn[] }) => req<Vacancy>('/vacancies', json('POST', body)),
  updateVacancy: (id: string, body: Partial<{ title: string; description: string; requirements: RequirementIn[] }>) => req<Vacancy>(`/vacancies/${id}`, json('PATCH', body)),
  deleteVacancy: (id: string) => req<undefined>(`/vacancies/${id}`, { method: 'DELETE' }),
  candidates: (vacancyId: string) => req<Candidate[]>(`/vacancies/${vacancyId}/candidates`),
  upload: (vacancyId: string, files: File[]) => {
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f))
    return req<UploadResult>(`/vacancies/${vacancyId}/candidates`, { method: 'POST', body: fd })
  },
  candidate: (id: string) => req<CandidateDetail>(`/candidates/${id}`),
  chat: (id: string) => req<ChatMessage[]>(`/candidates/${id}/chat`),
  askChat: (id: string, message: string) => req<ChatMessage[]>(`/candidates/${id}/chat`, json('POST', { message })),
  clearChat: (id: string) => req<undefined>(`/candidates/${id}/chat`, { method: 'DELETE' }),
  allCandidates: () => req<CandidateListItem[]>('/candidates'),
  prefs: () => req<Prefs>('/me/prefs'),
  savePrefs: (body: Pick<Prefs, 'appearance' | 'ui'>) => req<Prefs>('/me/prefs', json('PUT', body)),
  uploadBackground: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<Prefs>('/me/background', { method: 'PUT', body: fd })
  },
  deleteBackground: () => req<Prefs>('/me/background', { method: 'DELETE' }),
  backgroundUrl: (version: number) => `/api/me/background?v=${version}`,
  reanalyze: (id: string, full = false) => req<Candidate>(`/candidates/${id}/reanalyze${full ? '?full=true' : ''}`, { method: 'POST' }),
  secondOpinion: (id: string) => req<CandidateDetail>(`/candidates/${id}/second-opinion`, { method: 'POST' }),
  decide: (id: string, decision: Decision | null, why?: { reason: RejectReason; comment: string }) =>
    req<Candidate>(`/candidates/${id}/decision`, json('PUT', { decision, ...why })),
  matrix: (vacancyId: string) => req<Matrix>(`/vacancies/${vacancyId}/matrix`),
  today: () => req<Today>('/today'),
  queue: (vacancyId: string) => req<QueueItem[]>(`/vacancies/${vacancyId}/queue`),
  analyses: (id: string) => req<AnalysisVersion[]>(`/candidates/${id}/analyses`),
  history: (id: string) => req<HistoryEvent[]>(`/candidates/${id}/history`),
  fileUrl: (id: string) => `/api/candidates/${id}/file`,
  exportUrl: (id: string) => `/api/candidates/${id}/export`,
  matrixXlsxUrl: (vacancyId: string, ids?: string[]) =>
    `/api/vacancies/${vacancyId}/matrix.xlsx${ids?.length ? `?ids=${ids.map(encodeURIComponent).join(',')}` : ''}`,
  setConsent: (id: string, consent: 'unknown' | 'given' | 'withdrawn') => req<Candidate | null>(`/candidates/${id}/consent`, json('PUT', { consent })),
  vacancySummary: (id: string) => req<VacancyPoolSummary>(`/vacancies/${id}/summary`),
  makeVacancySummary: (id: string) => req<VacancyPoolSummary>(`/vacancies/${id}/summary`, { method: 'POST' }),
  reanalyzeVacancy: (id: string) => req<Candidate[]>(`/vacancies/${id}/reanalyze`, { method: 'POST' }),
  duplicateVacancy: (id: string) => req<Vacancy>(`/vacancies/${id}/duplicate`, { method: 'POST' }),
  organization: () => req<{ id: string; name: string; retention_days: number }>('/organization'),
  updateOrganization: (body: Partial<{ name: string; retention_days: number }>) => req<{ id: string; name: string; retention_days: number }>('/organization', json('PATCH', body)),
  audit: () => req<AuditEvent[]>('/audit?limit=200'),
  auditExportUrl: (from: string, to: string) => `/api/audit/export?${new URLSearchParams({ ...(from && { date_from: from }), ...(to && { date_to: to }) })}`,
  security: () => req<SecurityPolicy>('/organization/security'),
  updateSecurity: (body: Partial<Pick<SecurityPolicy, 'idle_minutes' | 'password_min_length' | 'password_classes' | 'password_max_age_days' | 'signup_mode' | 'signup_domains'>>) =>
    req<SecurityPolicy>('/organization/security', json('PATCH', body)),
  logoutAll: () => req<undefined>('/auth/logout-all', { method: 'POST' }),
  endSessions: (id: string) => req<User>(`/users/${id}/sessions/end`, { method: 'POST' }),
  aiUsage: () => req<{ month: string; provider: string; model: string; analyses: number }[]>('/reports/ai-usage'),
  metrics: () => req<Metrics>('/reports/metrics'),
  analytics: (days: number, vacancyId?: string) =>
    req<Analytics>(`/reports/analytics?days=${days}${vacancyId ? `&vacancy_id=${encodeURIComponent(vacancyId)}` : ''}`),
  aiSettings: () => req<AISettings>('/ai/settings'),
  saveAiSettings: (body: Pick<AISettings, 'preset' | 'roles' | 'prices' | 'monthly_budget' | 'user_daily_limit' | 'warn_percent' | 'pd_policy'>) =>
    req<AISettings>('/ai/settings', json('PUT', body)),
  addAiProvider: (body: AIProviderIn) => req<AIProvider>('/ai/providers', json('POST', body)),
  updateAiProvider: (id: string, body: AIProviderIn) => req<AIProvider>(`/ai/providers/${id}`, json('PUT', body)),
  deleteAiProvider: (id: string) => req<undefined>(`/ai/providers/${id}`, { method: 'DELETE' }),
  aiCatalog: () => req<AICatalog>('/ai/catalog'),
  aiModels: (id: string) => req<AIModels>(`/ai/providers/${id}/models`),
  aiQuickConnect: (body: AIQuickConnectIn) => req<AIQuickConnectOut>('/ai/quick-connect', json('POST', body)),
  testAiProvider: (id: string, model: string) => req<{ ok: boolean; message: string }>(`/ai/providers/${id}/test`, json('POST', { model })),
  aiStatus: () => req<{ source: 'organization' | 'server'; roles: Record<string, { provider: string; model: string }> }>('/ai/status'),
  aiBudget: () => req<AIBudget>('/ai/budget'),
  aiUsageMonth: (month?: string) => req<AIUsage>(`/ai/usage${month ? `?month=${month}` : ''}`),
  aiPricing: () => req<AIPricing>('/ai/pricing'),
  sourceCatalog: () => req<SourceCatalog>('/sources/catalog'),
  sources: () => req<ResumeSource[]>('/sources'),
  enabledSources: () => req<SourceBrief[]>('/sources/enabled'),
  addSource: (body: ResumeSourceIn) => req<ResumeSource>('/sources', json('POST', body)),
  updateSource: (id: string, body: ResumeSourceIn) => req<ResumeSource>(`/sources/${id}`, json('PUT', body)),
  deleteSource: (id: string) => req<undefined>(`/sources/${id}`, { method: 'DELETE' }),
  connectSource: (id: string) => req<{ url: string }>(`/sources/${id}/connect`, { method: 'POST' }),
  completeSourceLogin: (body: { code?: string; state?: string; redirect_url?: string }) => req<ResumeSource>('/sources/oauth/complete', json('POST', body)),
  checkSource: (id: string) => req<ResumeSource>(`/sources/${id}/check`, { method: 'POST' }),
  disconnectSource: (id: string) => req<ResumeSource>(`/sources/${id}/disconnect`, { method: 'POST' }),
  searchSource: (vacancyId: string, sourceId: string, body: SourceSearchIn) =>
    req<SourceSearchPage>(`/vacancies/${vacancyId}/sources/${sourceId}/search`, json('POST', body)),
  importFromSource: (vacancyId: string, sourceId: string, ids: string[]) =>
    req<UploadResult>(`/vacancies/${vacancyId}/sources/${sourceId}/import`, json('POST', { ids })),
  openContacts: (candidateId: string) => req<{ contacts: SourceContact[] }>(`/candidates/${candidateId}/contacts`, json('POST', { confirm: true })),
}

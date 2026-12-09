import type { AIBudget, Analytics, AIProvider, AIProviderIn, AISettings, AIUsage, AnalysisVersion, AuditEvent, Candidate, CandidateDetail, Decision, HistoryEvent, Invite, InviteInfo, Matrix, Metrics, QueueItem, RejectReason, RequirementIn, SystemStatus, Today, TransferProgress, VacancyPoolSummary, UploadResult, User, Vacancy, VacancySummary } from './types'

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

let onUnauthorized: () => void = () => {}
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn }

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('X-Requested-With', 'hra') // защита от CSRF, сервер отклоняет запросы без него
  const r = await fetch(`/api${path}`, { ...init, headers, credentials: 'same-origin' })
  if (r.status === 401 && !path.startsWith('/auth/')) onUnauthorized()
  if (!r.ok) {
    let msg = `Ошибка ${r.status}`
    try {
      const body = await r.json()
      if (typeof body.detail === 'string') msg = body.detail
    } catch { /* ответ без JSON */ }
    throw new ApiError(msg, r.status)
  }
  return r.status === 204 ? (undefined as T) : r.json()
}

const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

export const api = {
  authConfig: () => req<{ signup_allowed: boolean; first_run: boolean; local_mode?: boolean }>('/auth/config'),
  me: () => req<User>('/auth/me'),
  login: (email: string, password: string) => req<User>('/auth/login', json('POST', { email, password })),
  register: (body: { organization: string; name: string; email: string; password: string }) => req<User>('/auth/register', json('POST', body)),
  logout: () => req<void>('/auth/logout', { method: 'POST' }),
  changePassword: (current_password: string, new_password: string) => req<void>('/auth/password', json('POST', { current_password, new_password })),
  users: () => req<User[]>('/users'),
  createUser: (body: { email: string; name: string; role: 'admin' | 'recruiter'; temporary_password: string }) => req<User>('/users', json('POST', body)),
  transferStatus: () => req<TransferProgress>('/transfer'),
  startTransfer: (body: { server_url: string; email: string; password: string }) => req<TransferProgress>('/transfer', json('POST', body)),
  systemStatus: () => req<SystemStatus>('/admin/system'),
  invites: () => req<Invite[]>('/users/invites'),
  createInvite: (body: { role: 'admin' | 'recruiter'; email?: string }) => req<Invite>('/users/invites', json('POST', body)),
  revokeInvite: (id: string) => req<void>(`/users/invites/${id}`, { method: 'DELETE' }),
  inviteInfo: (token: string) => req<InviteInfo>(`/auth/invite/${encodeURIComponent(token)}`),
  acceptInvite: (token: string, body: { name: string; email: string; password: string }) => req<User>(`/auth/invite/${encodeURIComponent(token)}`, json('POST', body)),
  updateUser: (id: string, body: Partial<{ name: string; role: 'admin' | 'recruiter'; is_active: boolean }>) => req<User>(`/users/${id}`, json('PATCH', body)),
  vacancies: () => req<VacancySummary[]>('/vacancies'),
  vacancy: (id: string) => req<Vacancy>(`/vacancies/${id}`),
  extract: (description: string) => req<{ requirements: RequirementIn[] }>('/vacancies/extract-requirements', json('POST', { description })),
  createVacancy: (body: { title: string; description: string; requirements: RequirementIn[] }) => req<Vacancy>('/vacancies', json('POST', body)),
  updateVacancy: (id: string, body: Partial<{ title: string; description: string; requirements: RequirementIn[] }>) => req<Vacancy>(`/vacancies/${id}`, json('PATCH', body)),
  deleteVacancy: (id: string) => req<void>(`/vacancies/${id}`, { method: 'DELETE' }),
  candidates: (vacancyId: string) => req<Candidate[]>(`/vacancies/${vacancyId}/candidates`),
  upload: (vacancyId: string, files: File[]) => {
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f))
    return req<UploadResult>(`/vacancies/${vacancyId}/candidates`, { method: 'POST', body: fd })
  },
  candidate: (id: string) => req<CandidateDetail>(`/candidates/${id}`),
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
  aiUsage: () => req<{ month: string; provider: string; model: string; analyses: number }[]>('/reports/ai-usage'),
  metrics: () => req<Metrics>('/reports/metrics'),
  analytics: (days: number, vacancyId?: string) =>
    req<Analytics>(`/reports/analytics?days=${days}${vacancyId ? `&vacancy_id=${encodeURIComponent(vacancyId)}` : ''}`),
  aiSettings: () => req<AISettings>('/ai/settings'),
  saveAiSettings: (body: Pick<AISettings, 'preset' | 'roles' | 'prices' | 'monthly_budget' | 'user_daily_limit' | 'warn_percent' | 'pd_policy'>) =>
    req<AISettings>('/ai/settings', json('PUT', body)),
  addAiProvider: (body: AIProviderIn) => req<AIProvider>('/ai/providers', json('POST', body)),
  updateAiProvider: (id: string, body: AIProviderIn) => req<AIProvider>(`/ai/providers/${id}`, json('PUT', body)),
  deleteAiProvider: (id: string) => req<void>(`/ai/providers/${id}`, { method: 'DELETE' }),
  testAiProvider: (id: string, model: string) => req<{ ok: boolean; message: string }>(`/ai/providers/${id}/test`, json('POST', { model })),
  aiBudget: () => req<AIBudget>('/ai/budget'),
  aiUsageMonth: (month?: string) => req<AIUsage>(`/ai/usage${month ? `?month=${month}` : ''}`),
}

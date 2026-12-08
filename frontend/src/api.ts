import type { Candidate, CandidateDetail, Decision, Matrix, RequirementIn, UploadResult, Vacancy, VacancySummary } from './types'

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api${path}`, init)
  if (!r.ok) {
    let msg = `Ошибка ${r.status}`
    try {
      const body = await r.json()
      if (typeof body.detail === 'string') msg = body.detail
    } catch { /* ответ без JSON */ }
    throw new Error(msg)
  }
  return r.status === 204 ? (undefined as T) : r.json()
}

const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

export const api = {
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
  reanalyze: (id: string) => req<Candidate>(`/candidates/${id}/reanalyze`, { method: 'POST' }),
  decide: (id: string, decision: Decision | null) => req<Candidate>(`/candidates/${id}/decision`, json('PUT', { decision })),
  matrix: (vacancyId: string) => req<Matrix>(`/vacancies/${vacancyId}/matrix`),
  fileUrl: (id: string) => `/api/candidates/${id}/file`,
}

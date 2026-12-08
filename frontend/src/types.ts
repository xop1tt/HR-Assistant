export type Kind = 'must' | 'nice'
export type Status = 'yes' | 'no' | 'unknown' | 'pending'
export type Recommendation = 'good' | 'mid' | 'bad'
export type Decision = 'invite' | 'reserve' | 'reject'

export interface RequirementIn { text: string; kind: Kind }
export interface Requirement extends RequirementIn { id: string; position: number }

export interface VacancySummary {
  id: string; title: string; created_at: string
  candidates_total: number; candidates_done: number; candidates_good: number
}
export interface Vacancy { id: string; title: string; description: string; created_at: string; requirements: Requirement[] }

export interface Candidate {
  id: string; vacancy_id: string; file_name: string; display_name: string
  status: 'uploaded' | 'processing' | 'done' | 'error'; error: string
  decision: Decision | null; decided_at: string | null; created_at: string
  score: number | null; recommendation: Recommendation | null
  stale: boolean; consent: 'unknown' | 'given' | 'withdrawn'
}

export interface RequirementCheck { requirement_id: string; status: Exclude<Status, 'pending'>; evidence: string; comment: string }
export interface AnalysisResult {
  summary: string; requirements: RequirementCheck[]; strengths: string[]; weaknesses: string[]
  interview_questions: string[]; contradictions: string[]
}
export interface CandidateDetail extends Candidate {
  analysis: { id: string; score: number; recommendation: Recommendation; result: AnalysisResult
    provider: string; model: string; prompt_version: string; created_at: string } | null
  anonymized_text: string
  removed_personal_data: Record<string, number>
}

export interface Matrix {
  requirements: Requirement[]
  rows: { candidate: Candidate; cells: { requirement_id: string; status: Status; evidence: string }[] }[]
}

export interface UploadResult { candidates: Candidate[]; errors: { file_name: string; error: string }[] }

export interface User {
  id: string; email: string; name: string; role: 'admin' | 'recruiter'; is_active: boolean
  must_change_password: boolean; organization_id: string; organization_name: string
}

export interface AuditEvent {
  id: string; created_at: string; user_email: string; action: string
  object_type: string; object_id: string; details: Record<string, unknown>
}

export interface Metrics {
  candidates: number; analyzed: number; decided: number
  decisions: Partial<Record<Decision, number>>
  agreement_rate: number | null; median_hours_to_decision: number | null
}

export interface UpdateRelease {
  version: string
  channel: 'stable' | 'beta'
  tag: string
  published_at: string
  notes_url: string
  commit: string
  size: number
  newer: boolean
}

export interface UpdateStatus {
  enabled: boolean
  can_manage: boolean
  current_version: string
  channel: 'stable' | 'beta'
  auto_download: boolean
  signature_configured: boolean
  state: 'idle' | 'checking' | 'downloading'
  last_check_at: string | null
  last_error: string
  available: UpdateRelease | null
  update_available: boolean
  downloaded_version: string | null
}

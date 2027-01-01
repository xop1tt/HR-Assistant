export type Kind = 'must' | 'nice'
export type Status = 'yes' | 'claimed' | 'no' | 'unknown' | 'pending'
export type Recommendation = 'good' | 'mid' | 'bad'
export type Decision = 'invite' | 'reserve' | 'reject'
export type RejectReason = 'requirements' | 'experience' | 'conditions' | 'declined' | 'other'

// weight — важность внутри типа: 1 обычная, 2 повышенная, 3 ключевая.
export interface RequirementIn { text: string; kind: Kind; weight?: number }
export interface Requirement extends RequirementIn { id: string; position: number }

export interface VacancySummary {
  id: string; title: string; created_at: string
  candidates_total: number; candidates_done: number; candidates_good: number
}
export interface Vacancy { id: string; title: string; description: string; created_at: string; requirements: Requirement[] }

export type CandidateSource = 'upload' | 'hh' | 'superjob'
export interface Candidate {
  id: string; vacancy_id: string; file_name: string; display_name: string
  source?: CandidateSource; source_url?: string
  status: 'uploaded' | 'processing' | 'done' | 'error'; error: string
  decision: Decision | null; decided_at: string | null; created_at: string
  score: number | null; recommendation: Recommendation | null
  stale: boolean; consent: 'unknown' | 'given' | 'withdrawn'
}

export interface RequirementCheck { requirement_id: string; status: Exclude<Status, 'pending'>; evidence: string; comment: string }
// Противоречие: суть, фрагмент резюме и почему это стоит уточнить.
export interface Contradiction { title: string; quote: string; explanation: string }
// Вопрос к интервью: зачем его задавать, какое требование проверяет и как звучит хороший ответ.
export interface InterviewQuestion { text: string; reason: string; requirement_id: string | null; good_answer: string }
export interface SecondOpinion {
  provider: string; model: string; score: number; recommendation: Recommendation; summary: string; agree: boolean
  created_at: string
  diffs: { requirement_id: string; main: Status; other: Status; comment: string; evidence: string }[]
}
export interface AnalysisMeta {
  fallback?: boolean; cached?: boolean; stage?: 'screen' | 'full'
  screen?: { score: number; recommendation: Recommendation; model: string }
}
export interface AnalysisResult {
  summary: string; requirements: RequirementCheck[]; strengths: string[]; weaknesses: string[]
  interview_questions: InterviewQuestion[]; contradictions: Contradiction[]
  meta?: AnalysisMeta; second_opinion?: SecondOpinion
}
export interface CandidateDetail extends Candidate {
  analysis: { id: string; score: number; recommendation: Recommendation; result: AnalysisResult
    provider: string; model: string; prompt_version: string; created_at: string } | null
  anonymized_text: string
  removed_personal_data: Record<string, number>
  evidence_spans: Record<string, [number, number]>
}

export interface Matrix {
  requirements: Requirement[]
  rows: { candidate: Candidate; cells: { requirement_id: string; status: Status; evidence: string }[] }[]
}

export interface UploadResult { candidates: Candidate[]; errors: { file_name: string; error: string }[] }

export interface User {
  id: string; email: string; name: string; role: 'admin' | 'recruiter'; is_active: boolean
  must_change_password: boolean; organization_id: string; organization_name: string
  // Локальный режим настольной программы: один пользователь, без сотрудников.
  local_mode?: boolean
  // Требования к паролю по политике организации, текстом для подсказки.
  password_rules?: string
  // Пароль нужно сменить, потому что вышел его срок.
  password_expired?: boolean
  // Только в списке сотрудников: сколько открытых сеансов входа.
  active_sessions?: number | null
  // Сотрудник зарегистрировался сам и ждёт одобрения владельца.
  signup_pending?: boolean
  // На этом компьютере учётная запись ещё не настроена: показать мастер первого запуска.
  setup_required?: boolean
  // Версия своего фото; 0 — фото нет.
  avatar_version?: number
  // Включён двухфакторный вход: после пароля нужен код из приложения.
  two_factor?: boolean
  // Только в списке сотрудников: не может войти и просит вернуть доступ.
  access_requested_at?: string | null; access_lost_second_step?: boolean
}

export interface ResetInfo { email: string; organization_name: string; password_rules: string; second_step: boolean }

export interface TwoFactorStatus { enabled: boolean; enabled_at: string | null; backup_codes_left: number; available: boolean }
// Ключ приходит один раз; qr — готовая картинка data:.
export interface TwoFactorSetup { secret: string; uri: string; qr: string }

// Код восстановления пароля показывается один раз, вместе с обновлённой учётной записью.
export interface RecoveryResult { recovery_code: string; user: User }

export interface AuthConfig {
  signup_allowed: boolean; first_run: boolean; local_mode?: boolean
  // Первый запуск защищён кодом (HRA_SETUP_TOKEN): без него организацию не создать.
  setup_token_required?: boolean
  // На сервере настроена почта: можно получить ссылку для нового пароля письмом.
  mail_reset?: boolean
  // Сотрудники могут зарегистрироваться сами (владелец включил в «Безопасности»).
  join_allowed?: boolean
}

// Кто может зарегистрироваться сам: никто, с одобрением владельца, сразу.
export type SignupMode = 'off' | 'approval' | 'open'

// Политика безопасности организации (Настройки → Безопасность). 0 у простоя и срока пароля — выключено.
export interface SecurityPolicy {
  idle_minutes: number; password_min_length: number; password_classes: number; password_max_age_days: number
  session_hours: number; local_mode: boolean
  signup_mode: SignupMode; signup_domains: string[]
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

// Этап 6: «Сегодня», очередь обработки, версии анализа и история кандидата.
export interface TodayVacancy {
  id: string; title: string; total: number; new_24h: number; awaiting_decision: number
  in_progress: number; errors: number; stale: number
}
export interface Today {
  vacancies: TodayVacancy[]; decided_by_me_24h: number
  // Только владельцу: сколько сотрудников просят вернуть доступ.
  access_requests?: number
}
export interface QueueItem {
  candidate_id: string; display_name: string; file_name: string
  stage: 'queued' | 'running' | 'retry' | 'failed'; position: number | null
  attempts: number; max_attempts: number; created_at: string; message: string
}
export interface AnalysisVersion {
  id: string; created_at: string; score: number; recommendation: Recommendation
  provider: string; model: string; prompt_version: string; fallback: boolean; current_requirements: boolean
  score_delta: number | null
  changes: { requirement_id: string; text: string; before: Status | null; after: Status | null }[]
}
export interface HistoryEvent { at: string; action: string; user: string; details: Record<string, unknown> }

// Этап 7: настройки ИИ организации, бюджет и расход.
export type AIRole = 'fast' | 'strong' | 'fallback'
export type AIPreset = 'economy' | 'balanced' | 'quality' | 'screening'
export type AIRegion = 'ru' | 'foreign'
export type AIPolicy = 'ru_only' | 'any'
export type AIKind = 'openai_compatible' | 'gigachat'
export interface AIProviderOptions { scope?: string; folder_id?: string }
export interface AIProvider {
  id: string; name: string; base_url: string; kind: AIKind; template: string; options: AIProviderOptions
  key_hint: string; has_key: boolean
  region: AIRegion; max_concurrency: number; json_mode: boolean
  status: 'ok' | 'down' | 'unknown'; status_error: string; checked_at: string | null
}
export interface AIProviderIn {
  name: string; base_url: string; api_key: string; region: AIRegion | ''; max_concurrency: number; json_mode: boolean
  kind: AIKind; template: string; options: AIProviderOptions
}
export interface AITemplateChoice { value: string; label: string }
export interface AITemplate {
  id: string; title: string; vendor: string; kind: AIKind; base_url: string; region: AIRegion | ''; json_mode: boolean
  // sample_url — образец адреса своего сервера: только подсказка в поле, base_url у таких шаблонов пустой.
  sample_url?: string
  key_label: string; key_help: string; note?: string; model_hint?: string; private?: boolean
  // Простые подсказки для окна «Добавить провайдера».
  blurb?: string; key_url?: string; key_steps?: string[]; key_pattern?: string; needs_key?: boolean
  options: { scope?: { label: string; choices: AITemplateChoice[]; default: string }; folder_id?: { label: string; placeholder: string; help?: string } }
}
export interface AIQuickConnectIn {
  template: string; api_key: string; options: Record<string, string>; base_url?: string; name?: string; use_now?: boolean
}
export interface AIQuickConnectOut {
  ok: boolean; message: string; field?: 'key' | 'url' | 'scope' | 'folder_id' | ''
  provider?: AIProvider; models?: { fast: string; strong: string }; used?: boolean
  // Все модели провайдера: можно выбрать любую вместо выбранных программой.
  available?: string[]
}
export interface AICatalog { templates: AITemplate[]; private_hosts: boolean; ca_bundle: boolean; secret_ready: boolean }
export interface AIModels { ok: boolean; models: string[]; message: string }
export interface AIRoleSetting { provider_id: string; model: string }
export interface AIPrice { in: number; out: number }
export interface AISettings {
  providers: AIProvider[]; preset: AIPreset
  roles: Partial<Record<AIRole, AIRoleSetting>>; prices: Record<string, AIPrice>
  monthly_budget: number; user_daily_limit: number; warn_percent: number; pd_policy: AIPolicy
  secret_ready: boolean; source: 'organization' | 'server'
  server_roles: Partial<Record<AIRole, { provider: string; model: string }>>
}
export interface AIBudget {
  spent: number; budget: number; percent: number | null; warn: boolean; exceeded: boolean
  warn_percent: number; user_daily_limit: number; used_24h: number
}
export interface AIUsageRow { key: string; calls: number; tokens_in: number; tokens_out: number; cost: number }
export interface AIUsage {
  month: string; total: Omit<AIUsageRow, 'key'>
  by_model: AIUsageRow[]; by_task: AIUsageRow[]; by_user: AIUsageRow[]; by_day: AIUsageRow[]
}
export interface AIPricingRequest { id: string; tokens_in: number; tokens_out: number }
export interface AIPricingModel {
  model: string; provider?: string; in: number; out: number; url?: string
  role?: AIRole; source?: 'entered' | 'reference' | 'unknown'; costs: Record<string, number> | null
}
export interface AIPricing {
  checked: string; approximate: boolean; preset: AIPreset; analysis_role: AIRole
  requests: AIPricingRequest[]; reference: AIPricingModel[]; selected: AIPricingModel[]
}

// Этап 8: аналитика найма.
export interface Funnel { uploaded: number; analyzed: number; decided: number; invited: number }
export interface Analytics {
  days: number
  funnel: Funnel
  agreement: { decided: number; rate: number | null; matrix: Record<Recommendation, Record<Decision, number>> }
  median_hours_to_decision: number | null
  recruiters: { name: string; decided: number; agreement_rate: number | null; median_hours: number | null }[]
  reject_reasons: Record<string, number>
  vacancies: (Funnel & { id: string; title: string; agreement_rate: number | null; median_hours: number | null })[]
  spend: null | {
    total: number; per_candidate: number | null
    by_month: { month: string; cost: number }[]
    by_model: { model: string; calls: number; tokens: number; cost: number }[]
  }
  retention: null | { days: number; due_7d: number | null }
}

export interface PoolSummary {
  summary: string; leaders: { candidate_id: string; label: string; why: string }[]; gaps: string[]; advice: string
  count: number; provider: string; model: string; created_at: string
}
export interface VacancyPoolSummary { summary: PoolSummary | null; stale: boolean; pool: number }

export interface Invite { id: string; role: 'admin' | 'recruiter'; email: string; created_at: string; expires_at: string; token: string | null }
export interface InviteInfo { organization_name: string; role: 'admin' | 'recruiter'; email: string; expires_at: string; password_rules?: string }

export interface TransferProgress {
  state: 'idle' | 'running' | 'done' | 'error'; server: string; error: string
  vacancies: number; vacancies_total: number; candidates: number; candidates_total: number; skipped: number
}

// Личные настройки: внешний вид и состояние интерфейса (хранятся на сервере у пользователя).
export type BgMode = 'none' | 'image' | 'color' | 'gradient'
export type Density = 'compact' | 'normal' | 'comfortable'
export type Column = 'score' | 'coverage' | 'recommendation' | 'decision' | 'uploaded' | 'consent'
export type ThemeChoice = 'light' | 'dark' | 'system'
export type Lang = 'ru' | 'en'
export interface Appearance {
  bg_mode: BgMode; bg_image: string; bg_color: string; gradient: string[]; gradient_angle: number
  dim: number; panel_opacity: number; blur: boolean; accent: string; density: Density; font_scale: number
  motion: 'system' | 'reduce'; contrast: 'normal' | 'high'
  theme: ThemeChoice; language: Lang | null
}
export interface UIState { rail_collapsed: boolean; evidence_open: boolean; crash_reports: boolean; columns: Column[]; seen_notes: Record<string, number> }
export interface Prefs { appearance: Appearance; ui: UIState; background_version: number }
export interface CandidateListItem extends Candidate { vacancy_title: string }

// Площадки с резюме (hh.ru, SuperJob)
export type SourceKind = 'hh' | 'superjob'
export type ContactsMode = 'all' | 'admin' | 'off'
export interface SourceOptions { contact_email: string; default_area: string; contacts: ContactsMode }
export interface SourceCatalogItem { kind: SourceKind; title: string; register_url: string; docs_url: string; needs: string; fields: string[] }
export interface SourceCatalog { available: SourceCatalogItem[]; unavailable: { title: string; reason: string }[]; keys_storable: boolean }
export interface SourceAccountInfo { employer_id?: string; employer?: string; manager_id?: string; manager?: string; access?: { limit?: string } }
export interface ResumeSource {
  id: string; kind: SourceKind; title: string; name: string; enabled: boolean; client_id: string; key_hint: string; has_secret: boolean
  redirect_uri: string; options: SourceOptions; connected: boolean; status: 'disconnected' | 'ok' | 'error'; status_error: string
  checked_at: string | null; account: SourceAccountInfo
}
export interface ResumeSourceIn {
  kind: SourceKind; name: string; enabled: boolean; client_id: string; client_secret: string; redirect_uri: string; options: SourceOptions
}
export interface SourceBrief {
  id: string; kind: SourceKind; title: string; name: string; connected: boolean; status: ResumeSource['status']; status_error: string
  default_area: string; contacts: ContactsMode
}
export type SourceExperience = '' | 'noExperience' | 'between1And3' | 'between3And6' | 'moreThan6'
export type SourceOrder = 'relevance' | 'publication_time' | 'salary_desc' | 'salary_asc'
export interface SourceSearchIn {
  text: string; area: string; experience: SourceExperience; salary_from: number | null; salary_to: number | null
  period_days: number; order_by: SourceOrder; page: number; per_page: number
}
export interface SourceSearchItem {
  id: string; title: string; url: string; area: string; salary: string; experience_months: number | null
  recent_jobs: string[]; updated_at: string; imported: boolean
}
export interface SourceSearchPage { items: SourceSearchItem[]; found: number; page: number; pages: number }
export interface SourceContact { kind: string; label: string; value: string }

// Сообщение чата с моделью по резюме кандидата.
export interface ChatMessage { role: 'user' | 'assistant'; text: string; at: string; author?: string; model?: string }

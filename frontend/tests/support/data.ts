import type { AIBudget, AICatalog, AIModels, AIProvider, AIQuickConnectOut, AISettings, AITemplate, AIUsage, AnalysisVersion, Analytics, AuditEvent, AuthConfig,
  CandidateDetail, ChatMessage, HistoryEvent, Invite, Matrix, PoolSummary, Prefs, QueueItem, Requirement, RequirementIn, ResumeSource, SecondOpinion,
  SecurityPolicy, SourceCatalog, SourceContact, SourceSearchPage, Status, Today, TransferProgress, TwoFactorStatus, User, Vacancy, VacancyPoolSummary } from '../../src/types'
import { must } from './must'

// Выдуманные данные для тестов: одна компания, две вакансии, шесть кандидатов.
export type Req = RequirementIn
export const NOW = '2026-06-15T09:00:00Z'
// Новый при каждом запуске: пароля, похожего на настоящий, в коде нет.
export const PASSWORD = crypto.randomUUID()
/** Код из приложения, который принимает поддельный сервер. */
export const CODE = '246810'

export const owner = (): User => ({
  id: 'me', email: 'anna@romashka.test', name: 'Анна Смирнова', role: 'admin', is_active: true, must_change_password: false,
  organization_id: 'org', organization_name: 'Ромашка', avatar_version: 0,
})
export const member = (id: string, patch: Partial<User> = {}): User => ({
  ...owner(), id, email: `${id}@romashka.test`, name: `Сотрудник ${id}`, role: 'recruiter', active_sessions: 0, ...patch,
})

export const REQUIREMENTS: Requirement[] = [
  { id: 'r1', position: 0, text: 'Опыт работы от 3 лет: продажи', kind: 'must', weight: 2 },
  { id: 'r2', position: 1, text: 'Английский язык: уровень не ниже B2 (выше среднего)', kind: 'must', weight: 1 },
  { id: 'r3', position: 2, text: 'Знание CRM', kind: 'nice', weight: 3 },
  { id: 'r4', position: 3, text: 'Водительские права', kind: 'nice', weight: 1 },
]
export const vacancy = (id: string, title: string): Vacancy => ({ id, title, description: 'Ищем человека в команду.', created_at: '2026-06-01T09:00:00Z', requirements: structuredClone(REQUIREMENTS) })

const TEXT = 'Менеджер по продажам, компания «Вега», 5 лет. Английский — B2, сертификат. Работал в amoCRM каждый день.'
const span = (s: string): [number, number] => [TEXT.indexOf(s), TEXT.indexOf(s) + s.length]

/** Проанализированный кандидат. statuses — итог по требованиям r1…r4. */
export function candidate(id: string, name: string, patch: Partial<CandidateDetail> = {}, statuses: Exclude<Status, 'pending'>[] = ['yes', 'yes', 'claimed', 'unknown']): CandidateDetail {
  const score = patch.score === undefined ? 82 : patch.score
  const recommendation = patch.recommendation ?? 'good'
  const quotes = ['компания «Вега», 5 лет', 'Английский — B2', 'Работал в amoCRM каждый день', '']
  return {
    id, vacancy_id: 'v1', file_name: `${id}.pdf`, display_name: name, status: 'done', error: '', decision: null, decided_at: null,
    created_at: '2026-06-10T09:00:00Z', score, recommendation, stale: false, consent: 'unknown', source: 'upload',
    analysis: {
      id: `a-${id}`, score: score ?? 0, recommendation, provider: 'GigaChat', model: 'GigaChat-2-Max', prompt_version: 'v7', created_at: NOW,
      result: {
        summary: `${name}: опыт в продажах подтверждён.`,
        requirements: statuses.map((status, i) => ({ requirement_id: `r${i + 1}`, status, evidence: status === 'unknown' ? '' : must(quotes[i]), comment: i === 0 ? 'Пять лет в одной компании.' : '' })),
        strengths: ['Долго работал на одном месте'], weaknesses: ['Нет данных о правах'],
        interview_questions: [
          { text: 'Какой план продаж вы выполняли?', reason: 'Проверить масштаб', requirement_id: 'r1', good_answer: 'Называет цифры' },
          { text: 'Готовы ли к командировкам?', reason: '', requirement_id: null, good_answer: '' },
        ],
        contradictions: [{ title: 'Не сходятся даты', quote: '5 лет', explanation: 'В другом месте указано 4 года.' }],
      },
    },
    anonymized_text: TEXT, removed_personal_data: { name: 1, phone: 2, email: 0 },
    evidence_spans: { r1: span(must(quotes[0])), r2: span(must(quotes[1])) },
    ...patch,
  }
}

export function matrix(v: Vacancy, all: CandidateDetail[]): Matrix {
  return {
    requirements: v.requirements,
    rows: all.filter((c) => c.vacancy_id === v.id).map((c) => ({
      candidate: c,
      cells: v.requirements.map((r) => {
        const check = c.analysis?.result.requirements.find((y) => y.requirement_id === r.id)
        return { requirement_id: r.id, status: check?.status ?? 'pending', evidence: check?.evidence ?? '' }
      }),
    })),
  }
}
export const secondOpinion = (): SecondOpinion => ({
  provider: 'YandexGPT', model: 'yandexgpt', score: 64, recommendation: 'mid', summary: 'Опыт есть, но мало цифр.', agree: false, created_at: NOW,
  diffs: [{ requirement_id: 'r2', main: 'yes', other: 'claimed', comment: 'Сертификат не приложен', evidence: 'Английский — B2' },
    { requirement_id: 'gone', main: 'no', other: 'yes', comment: '', evidence: '' }],
})
export const poolSummary = (): PoolSummary => ({
  summary: 'Двое подходят уверенно.', leaders: [{ candidate_id: 'c1', label: 'Кандидат 1', why: 'пять лет в продажах' }, { candidate_id: 'gone', label: 'Кандидат 9', why: 'удалён' }],
  gaps: ['Мало кто знает CRM'], advice: 'Спросите о CRM на интервью.', count: 3, provider: 'GigaChat', model: 'GigaChat-2-Max', created_at: NOW,
})

export const provider = (id: string, patch: Partial<AIProvider> = {}): AIProvider => ({
  id, name: 'GigaChat', base_url: 'https://gigachat.test/api/v1', kind: 'gigachat', template: 'gigachat', options: { scope: 'GIGACHAT_API_PERS' },
  key_hint: '9f3a', has_key: true, region: 'ru', max_concurrency: 4, json_mode: false, status: 'ok', status_error: '', checked_at: NOW, ...patch,
})
const template = (id: string, title: string, patch: Partial<AITemplate> = {}): AITemplate => ({
  id, title, vendor: 'Поставщик', kind: 'openai_compatible', base_url: `https://${id}.test/v1`, region: 'ru', json_mode: true, key_label: 'API-ключ', key_help: 'Ключ с сайта', options: {}, ...patch,
})
export const TEMPLATES = (): AITemplate[] => [
  template('custom', 'Другой сервис', { vendor: '', region: '', key_label: '', key_help: '' }),
  template('gigachat', 'GigaChat', {
    kind: 'gigachat', vendor: 'Сбер', key_url: 'https://developers.sber.test/key', key_steps: ['Войдите', 'Скопируйте ключ'], key_pattern: '^[A-Za-z0-9+/=]{20,}$', blurb: 'Работает в России',
    note: 'Нужен сертификат Минцифры.', model_hint: 'GigaChat-2',
    options: { scope: { label: 'Кто вы', default: 'GIGACHAT_API_PERS', choices: [{ value: 'GIGACHAT_API_PERS', label: 'Я сам' }, { value: 'GIGACHAT_API_CORP', label: 'Компания' }] } },
  }),
  template('yandex', 'YandexGPT', {
    vendor: 'Яндекс', key_url: 'https://aistudio.yandex.test/', key_steps: ['Создайте API-ключ'], key_pattern: '^AQVN[A-Za-z0-9_-]{10,}$',
    options: { folder_id: { label: 'Код каталога', placeholder: 'b1g…', help: '' } },
  }),
  template('ollama', 'Ollama', { vendor: 'на своём компьютере', base_url: '', sample_url: 'http://ai.example.com:11434/v1', private: true, needs_key: false }),
]
export const source = (id: string, patch: Partial<ResumeSource> = {}): ResumeSource => ({
  id, kind: 'hh', title: 'hh.ru', name: 'hh.ru', enabled: true, client_id: 'client-1', key_hint: '77aa', has_secret: true, redirect_uri: 'http://localhost:3000/',
  options: { contact_email: 'hr@romashka.test', default_area: '113', contacts: 'all' }, connected: true, status: 'ok', status_error: '', checked_at: NOW,
  account: { employer: 'ООО «Ромашка»', manager: 'Анна Смирнова', access: { limit: '500 просмотров' } }, ...patch,
})

export function database() {
  const me = owner()
  return {
    owner: me,
    user: me as User | null,
    authConfig: { signup_allowed: false, first_run: false } as AuthConfig,
    users: [me, member('petr', { active_sessions: 2 }), member('olga', { is_active: false, name: '' })] as User[],
    invites: [{ id: 'i1', role: 'recruiter', email: 'novy@romashka.test', created_at: NOW, expires_at: '2026-06-22T09:00:00Z', token: null }] as Invite[],
    prefs: {
      appearance: { bg_mode: 'none', bg_image: 'graphite', bg_color: '#101317', gradient: ['#141821', '#1d1530'], gradient_angle: 135, dim: 55, panel_opacity: 92,
        blur: false, accent: '#4C8DFF', density: 'normal', font_scale: 100, motion: 'system', contrast: 'normal', theme: 'dark', language: null },
      ui: { rail_collapsed: false, evidence_open: true, crash_reports: true, seen_notes: {}, columns: ['score', 'coverage', 'recommendation', 'decision', 'uploaded'] },
      background_version: 0,
    } as Prefs,
    vacancies: [vacancy('v1', 'Менеджер по продажам'), { ...vacancy('v2', 'Бухгалтер'), requirements: [] }] as Vacancy[],
    candidates: [
      candidate('c1', 'Иван Петров', { score: 91 }),
      candidate('c2', 'Мария Соколова', { score: 63, recommendation: 'mid', stale: true, created_at: '2026-06-12T09:00:00Z' }, ['claimed', 'yes', 'no', 'unknown']),
      candidate('c3', 'Олег Дубов', { score: 34, recommendation: 'bad', decision: 'reject', consent: 'given' }, ['no', 'no', 'yes', 'yes']),
      candidate('c4', 'Нина Белова', { score: null, recommendation: null, status: 'error', error: 'Модель не ответила', analysis: null, evidence_spans: {}, anonymized_text: '' }),
      candidate('c5', 'Павел Лисин', { score: 77, source: 'hh', source_url: 'https://hh.ru/resume/1' }),
      candidate('c6', 'Вера Ким', { vacancy_id: 'v2', score: 70, recommendation: 'mid', decision: 'reserve' }),
    ],
    extracted: [{ text: 'Опыт работы от 5 лет: B2B', kind: 'must', weight: 1 }, { text: 'Немецкий язык: родной', kind: 'nice', weight: 1 }, { text: 'Знание Excel', kind: 'nice', weight: 1 }] as Req[],
    pool: { summary: null, stale: false, pool: 3 } as VacancyPoolSummary,
    queue: [{ candidate_id: 'c4', display_name: 'Нина Белова', file_name: 'c4.pdf', stage: 'failed', position: null, attempts: 3, max_attempts: 3, created_at: NOW, message: 'Модель не ответила' }] as QueueItem[],
    today: {
      decided_by_me_24h: 4,
      vacancies: [{ id: 'v1', title: 'Менеджер по продажам', total: 5, new_24h: 2, awaiting_decision: 3, in_progress: 1, errors: 1, stale: 1 },
        { id: 'v2', title: 'Бухгалтер', total: 1, new_24h: 0, awaiting_decision: 0, in_progress: 0, errors: 0, stale: 0 }],
    } as Today,
    chat: [] as ChatMessage[],
    analyses: [
      { id: 'a2', created_at: NOW, score: 91, recommendation: 'good', provider: 'GigaChat', model: 'GigaChat-2-Max', prompt_version: 'v7', fallback: true, current_requirements: true, score_delta: 9,
        changes: [{ requirement_id: 'r1', text: 'Опыт', before: 'claimed', after: 'yes' }, { requirement_id: 'r3', text: 'CRM', before: null, after: 'claimed' }] },
      { id: 'a1', created_at: '2026-06-11T09:00:00Z', score: 82, recommendation: 'good', provider: 'GigaChat', model: 'GigaChat-2', prompt_version: 'v6', fallback: false, current_requirements: false, score_delta: null, changes: [] },
    ] as AnalysisVersion[],
    history: [
      { at: NOW, action: 'candidate.decision', user: 'Анна Смирнова', details: { decision: 'reject', reason: 'experience', comment: 'мало сделок' } },
      { at: NOW, action: 'candidate.decision', user: 'Анна Смирнова', details: { decision: null } },
      { at: NOW, action: 'analysis.done', user: '', details: { score: 82, recommendation: 'good' } },
      { at: NOW, action: 'candidate.consent', user: 'Анна Смирнова', details: { consent: 'given' } },
      { at: NOW, action: 'candidate.upload', user: 'Анна Смирнова', details: { file: 'c1.pdf' } },
      { at: NOW, action: 'candidate.unknown', user: 'Анна Смирнова', details: {} },
    ] as HistoryEvent[],
    contacts: [{ kind: 'phone', label: 'Телефон', value: '+7 (900) 000-00-01' }, { kind: 'email', label: 'Почта', value: 'pavel@mail.test' }, { kind: 'telegram', label: 'Telegram', value: '@pavel' }] as SourceContact[],
    organization: { id: 'org', name: 'Ромашка', retention_days: 180 },
    audit: [
      { id: 'e1', created_at: NOW, user_email: 'anna@romashka.test', action: 'candidate.decision', object_type: 'candidate', object_id: 'c3', details: { reason: 'experience', comment: 'мало сделок' } },
      { id: 'e2', created_at: NOW, user_email: 'petr@romashka.test', action: 'auth.login', object_type: 'user', object_id: 'petr', details: {} },
    ] as AuditEvent[],
    security: { idle_minutes: 45, password_min_length: 12, password_classes: 3, password_max_age_days: 90, session_hours: 12, local_mode: false, signup_mode: 'off', signup_domains: ['romashka.test'] } as SecurityPolicy,
    analytics: {
      days: 30, funnel: { uploaded: 40, analyzed: 38, decided: 20, invited: 5 },
      agreement: { decided: 20, rate: 0.75, matrix: { good: { invite: 5, reserve: 1, reject: 0 }, mid: { invite: 0, reserve: 4, reject: 2 }, bad: { invite: 0, reserve: 1, reject: 7 } } },
      median_hours_to_decision: 30.5,
      recruiters: [{ name: 'Анна Смирнова', decided: 12, agreement_rate: 0.8, median_hours: 72 }],
      reject_reasons: { experience: 6, none: 2, odd: 1 },
      vacancies: [{ id: 'v1', title: 'Менеджер по продажам', uploaded: 35, analyzed: 33, decided: 18, invited: 5, agreement_rate: null, median_hours: null },
        { id: 'v2', title: 'Бухгалтер', uploaded: 5, analyzed: 5, decided: 2, invited: 0, agreement_rate: 0.5, median_hours: 5 }],
      spend: { total: 1234, per_candidate: 30.5, by_month: [{ month: '2026-05', cost: 900 }, { month: '2026-06', cost: 334 }], by_model: [{ model: 'GigaChat-2-Max', calls: 38, tokens: 1_200_000, cost: 1234 }] },
      retention: { days: 180, due_7d: 3 },
    } as Analytics,
    ai: {
      providers: [provider('p1'), provider('p2', { name: 'OpenAI', kind: 'openai_compatible', template: 'openai', options: {}, region: 'foreign', status: 'down', status_error: 'Нет связи', key_hint: '' }),
        provider('p3', { name: 'YandexGPT', kind: 'openai_compatible', template: 'yandex', options: { folder_id: 'b1gtest' }, has_key: false, status: 'unknown' })],
      preset: 'balanced', roles: { fast: { provider_id: 'p1', model: 'GigaChat-2' }, strong: { provider_id: 'p1', model: 'GigaChat-2-Max' } },
      prices: { 'GigaChat-2': { in: 200, out: 200 }, 'GigaChat-Pro': { in: 1500, out: 1500 } },
      monthly_budget: 5000, user_daily_limit: 100, warn_percent: 80, pd_policy: 'ru_only', secret_ready: true, source: 'organization', server_roles: {},
    } as AISettings,
    models: { ok: true, models: ['GigaChat-2', 'GigaChat-2-Pro', 'GigaChat-2-Max'], message: '' } as AIModels,
    catalog: { templates: TEMPLATES(), private_hosts: false, ca_bundle: true, secret_ready: true } as AICatalog,
    quickConnect: { ok: true, message: 'GigaChat подключён.', provider: provider('p1'), models: { fast: 'GigaChat-2', strong: 'GigaChat-2-Max' }, used: true, available: ['GigaChat-2', 'GigaChat-2-Pro', 'GigaChat-2-Max'] } as AIQuickConnectOut,
    aiStatus: { source: 'organization', roles: { strong: { provider: 'GigaChat', model: 'GigaChat-2-Max' } } } as { source: string; roles: Record<string, { provider: string; model: string }> },
    budget: { spent: 1234.5, budget: 5000, percent: 25, warn: false, exceeded: false, warn_percent: 80, user_daily_limit: 100, used_24h: 3 } as AIBudget,
    usage: {
      month: '2026-06', total: { calls: 42, tokens_in: 1_500_000, tokens_out: 100_000, cost: 1234.5 },
      by_model: [{ key: 'GigaChat · GigaChat-Pro', calls: 2, tokens_in: 1500, tokens_out: 200, cost: 4.5 }, { key: 'GigaChat · GigaChat-2', calls: 40, tokens_in: 400, tokens_out: 100, cost: 1230 }],
      by_task: [{ key: 'analyze_candidate', calls: 38, tokens_in: 1, tokens_out: 1, cost: 1200 }, { key: 'other_task', calls: 4, tokens_in: 1, tokens_out: 1, cost: 30 }],
      by_user: [{ key: 'Анна Смирнова', calls: 42, tokens_in: 1, tokens_out: 1, cost: 1230 }], by_day: [],
    } as AIUsage,
    sources: [source('s1'), source('s2', { kind: 'superjob', title: 'SuperJob', name: 'SuperJob', connected: false, status: 'disconnected', enabled: false, account: {}, has_secret: true })] as ResumeSource[],
    sourceCatalog: {
      available: [{ kind: 'hh', title: 'hh.ru', register_url: 'https://dev.hh.test/', docs_url: 'https://api.hh.test/', needs: 'Нужен платный доступ.', fields: [] },
        { kind: 'superjob', title: 'SuperJob', register_url: 'https://api.superjob.test/register', docs_url: 'https://api.superjob.test/', needs: 'Нужен договор.', fields: [] }],
      unavailable: [{ title: 'Авито', reason: 'нет открытого API' }], keys_storable: true,
    } as SourceCatalog,
    found: {
      items: [{ id: 'h1', title: 'Менеджер по продажам', url: 'https://hh.ru/resume/h1', area: 'Казань', salary: '120 000 ₽', experience_months: 62, recent_jobs: ['Вега', 'Орион'], updated_at: NOW, imported: false },
        { id: 'h2', title: '', url: '', area: '', salary: '', experience_months: 0, recent_jobs: [], updated_at: '', imported: false },
        { id: 'h3', title: 'Старший менеджер', url: '', area: 'Москва', salary: '', experience_months: null, recent_jobs: [], updated_at: '', imported: true }],
      found: 45, page: 0, pages: 3,
    } as SourceSearchPage,
    twoFactor: { enabled: false, enabled_at: null, backup_codes_left: 0, available: true } as TwoFactorStatus,
    backupCodes: ['AAAAA-22222', 'BBBBB-33333'],
    transfer: { state: 'idle', server: '', error: '', vacancies: 0, vacancies_total: 0, candidates: 0, candidates_total: 0, skipped: 0 } as TransferProgress,
  }
}

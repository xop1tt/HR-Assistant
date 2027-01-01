import {
  CODE, candidate as newCandidate, database as newDatabase, matrix as newMatrix, member as newMember, NOW, PASSWORD, poolSummary as newPoolSummary, provider as newProvider, type Req, secondOpinion as newSecondOpinion, source as newSource, vacancy as newVacancy,
} from './data'
import { must } from './must'
import { QR } from './qr'

// Сервер программы в памяти: отвечает на те же адреса, что и настоящий, и помнит изменения.
// Тест меняет db до запуска или переопределяет один ответ через server.on(...).

export type Call = { method: string; path: string; query: URLSearchParams; body: unknown; headers: Headers }
type Params = Record<string, string>
type Handler = (c: Call, p: Params) => unknown

class Reply { constructor(public status: number, public body?: unknown) {} }
/** Ответ с кодом: reply(409, 'Уже есть') → {"detail": "Уже есть"}. */
export const reply = (status: number, body?: unknown) => new Reply(status, typeof body === 'string' ? { detail: body } : body)

let db = newDatabase()
let extra = new Map<string, Handler>()
let calls: Call[] = []

const find = <T extends { id: string }>(list: T[], id: string | undefined) => {
  const found = list.find((y) => y.id === id)
  if (!found) throw reply(404, 'Не найдено')
  return found
}
const drop = <T extends { id: string }>(list: T[], id: string | undefined) => {
  find(list, id)
  list.splice(list.findIndex((x) => x.id === id), 1)
}
const candidate = (id: string | undefined) => find(db.candidates, id)

/** Второй шаг, как на сервере: без кода — 428, с неверным — 401. */
const secondStep = (code?: string) => {
  if (!code) return reply(428, 'Введите код из приложения-аутентификатора')
  return code === CODE || db.backupCodes.includes(code) ? null : reply(401, 'Код не подошёл')
}

const ROUTES: Record<string, Handler> = {
  'GET /auth/config': () => db.authConfig,
  'GET /auth/me': () => db.user ?? reply(401, 'Войдите в программу'),
  'POST /auth/login': (c) => {
    const { password, code } = c.body as { password: string; code?: string }
    if (password !== PASSWORD) return reply(401, 'Неверный логин или пароль')
    const refused = db.owner.two_factor && secondStep(code)
    if (refused) return refused
    db.user = db.owner
    return db.user
  },
  'POST /auth/logout': () => { db.user = null; return reply(204) },
  'POST /auth/logout-all': () => { db.user = null; return reply(204) },
  'POST /auth/register': (c) => { const body = c.body as { email: string }; db.user = { ...db.owner, email: body.email }; return db.user },
  'POST /auth/join': (c) => ({ pending: true, organization_name: 'Ромашка', user: null, ...(c.body as object) }),
  'POST /auth/password': () => reply(204),
  'PATCH /auth/me': (c) => {
    const body = c.body as { name?: string; login?: string }
    db.user = { ...must(db.user), ...(body.name !== undefined && { name: body.name }), ...(body.login !== undefined && { email: body.login }) }
    return db.user
  },
  'POST /auth/local/setup': (c) => {
    const body = c.body as { login: string; name: string }
    db.user = { ...must(db.user), email: body.login, name: body.name, setup_required: false }
    return { recovery_code: 'AAAAA-BBBBB-CCCCC-DDDDD', user: db.user }
  },
  'GET /auth/2fa': () => db.twoFactor,
  'POST /auth/2fa/setup': () => ({ secret: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', uri: 'otpauth://totp/x', qr: QR }),
  'POST /auth/2fa/enable': (c) => {
    if ((c.body as { code: string }).code !== CODE) return reply(400, 'Код не подошёл')
    db.twoFactor = { ...db.twoFactor, enabled: true, enabled_at: NOW, backup_codes_left: 10 }
    return { backup_codes: db.backupCodes }
  },
  'POST /auth/2fa/disable': () => { db.twoFactor = { ...db.twoFactor, enabled: false, enabled_at: null, backup_codes_left: 0 }; return db.twoFactor },
  'POST /auth/2fa/backup-codes': () => { db.twoFactor = { ...db.twoFactor, backup_codes_left: 10 }; return { backup_codes: ['NEWNE-WNEWN'] } },
  'POST /auth/forgot': () => reply(202, { ok: true }),
  'POST /auth/reset-info': () => ({ email: 'anna@romashka.test', organization_name: 'Ромашка', password_rules: 'не короче 12 символов', second_step: Boolean(db.owner.two_factor) }),
  'POST /auth/reset': (c) => {
    const refused = db.owner.two_factor && secondStep((c.body as { code?: string }).code)
    if (refused) return refused
    db.user = db.owner
    return db.user
  },
  'POST /users/:id/reset-link': (_, p) => { Object.assign(find(db.users, p.id), { access_requested_at: null }); return { token: 'tok-456', expires_at: NOW } },
  'DELETE /users/:id/access-request': (_, p) => { Object.assign(find(db.users, p.id), { access_requested_at: null }); return reply(204) },
  'POST /users/:id/2fa/reset': (_, p) => Object.assign(find(db.users, p.id), { two_factor: false, active_sessions: 0 }),
  'POST /auth/recover': (c) => {
    const refused = db.owner.two_factor && secondStep((c.body as { code?: string }).code)
    if (refused) return refused
    db.user = db.owner; return { recovery_code: 'NEW11-NEW22-NEW33-NEW44', user: db.owner }
  },
  'POST /auth/local/reset': (c) => {
    const body = c.body as { code?: string; drop_second_step: boolean }
    const refused = db.owner.two_factor && !body.drop_second_step && secondStep(body.code)
    if (refused) return refused
    db.user = { ...db.owner, two_factor: db.owner.two_factor && !body.drop_second_step }
    return { recovery_code: 'NEW11-NEW22-NEW33-NEW44', user: db.user }
  },
  'POST /auth/recovery-code': () => ({ recovery_code: 'EEEEE-FFFFF-GGGGG-HHHHH', user: db.user }),
  'POST /auth/invite-info': () => ({ organization_name: 'Ромашка', role: 'recruiter', email: '', expires_at: NOW }),
  'POST /auth/invite-accept': (c) => { const body = c.body as { email: string }; db.user = { ...db.owner, role: 'recruiter', email: body.email }; return db.user },

  'PUT /me/avatar': () => ({ avatar_version: 3 }),
  'DELETE /me/avatar': () => ({ avatar_version: 0 }),
  'GET /me/prefs': () => db.prefs,
  'PUT /me/prefs': (c) => { db.prefs = { ...db.prefs, ...(c.body as object) }; return db.prefs },
  'PUT /me/background': () => { db.prefs = { ...db.prefs, background_version: 7, appearance: { ...db.prefs.appearance, bg_mode: 'image', bg_image: 'upload' } }; return db.prefs },
  'DELETE /me/background': () => { db.prefs = { ...db.prefs, background_version: 0, appearance: { ...db.prefs.appearance, bg_image: 'graphite' } }; return db.prefs },

  'GET /users': () => db.users,
  'POST /users': (c) => { const user = { ...newMember('new'), ...(c.body as object) }; db.users.push(user); return user },
  'PATCH /users/:id': (c, p) => Object.assign(find(db.users, p.id), c.body),
  'POST /users/:id/approve': (_, p) => Object.assign(find(db.users, p.id), { signup_pending: false, is_active: true }),
  'DELETE /users/:id/signup': (_, p) => { drop(db.users, p.id); return reply(204) },
  'POST /users/:id/sessions/end': (_, p) => Object.assign(find(db.users, p.id), { active_sessions: 0 }),
  'GET /users/invites': () => db.invites,
  'POST /users/invites': (c) => {
    const body = c.body as { role: 'admin' | 'recruiter'; email?: string }
    const inv = { id: `i${db.invites.length + 1}`, role: body.role, email: body.email ?? '', created_at: NOW, expires_at: '2026-06-22T09:00:00Z', token: null }
    db.invites.push(inv)
    return { ...inv, token: 'tok-123' }
  },
  'DELETE /users/invites/:id': (_, p) => { drop(db.invites, p.id); return reply(204) },

  'GET /vacancies': () => db.vacancies.map((v) => {
    const list = db.candidates.filter((c) => c.vacancy_id === v.id)
    return { id: v.id, title: v.title, created_at: v.created_at, candidates_total: list.length,
      candidates_done: list.filter((c) => c.status === 'done').length, candidates_good: list.filter((c) => c.recommendation === 'good').length }
  }),
  'POST /vacancies': (c) => {
    const body = c.body as { title: string; description: string; requirements: Req[] }
    const vacancy = { ...newVacancy('v9', body.title), description: body.description, requirements: body.requirements.map((r, i) => ({ ...r, id: `n${i}`, position: i })) }
    db.vacancies.push(vacancy)
    return vacancy
  },
  'POST /vacancies/extract-requirements': () => ({ requirements: db.extracted }),
  'GET /vacancies/:id': (_, p) => find(db.vacancies, p.id),
  'PATCH /vacancies/:id': (c, p) => {
    const body = c.body as { title?: string; requirements?: Req[] }
    return Object.assign(find(db.vacancies, p.id), body, body.requirements && { requirements: body.requirements.map((r, i) => ({ ...r, id: `r${i + 1}`, position: i })) })
  },
  'DELETE /vacancies/:id': (_, p) => { drop(db.vacancies, p.id); return reply(204) },
  'POST /vacancies/:id/duplicate': (_, p) => { const copy = { ...find(db.vacancies, p.id), id: 'v8', title: `${find(db.vacancies, p.id).title} (копия)` }; db.vacancies.push(copy); return copy },
  'POST /vacancies/:id/reanalyze': (_, p) => { const list = db.candidates.filter((c) => c.vacancy_id === p.id); list.forEach((c) => { c.stale = false }); return list },
  'GET /vacancies/:id/summary': () => db.pool,
  'POST /vacancies/:id/summary': () => { db.pool = { summary: newPoolSummary(), stale: false, pool: 3 }; return db.pool },
  'GET /vacancies/:id/queue': () => db.queue,
  'GET /vacancies/:id/matrix': (_, p) => newMatrix(find(db.vacancies, p.id), db.candidates),
  'GET /vacancies/:id/candidates': (_, p) => db.candidates.filter((c) => c.vacancy_id === p.id),
  'POST /vacancies/:id/candidates': (c, p) => {
    const files = (c.body as FormData).getAll('files') as File[]
    const added = files.map((f, i) => ({ ...newCandidate(`u${i}`, 'Новый Кандидат'), vacancy_id: must(p.id), file_name: f.name }))
    db.candidates.push(...added)
    return { candidates: added, errors: [] }
  },

  'GET /candidates': () => db.candidates.map((c) => ({ ...c, vacancy_title: db.vacancies.find((v) => v.id === c.vacancy_id)?.title ?? '' })),
  'GET /candidates/:id': (_, p) => candidate(p.id),
  'PUT /candidates/:id/decision': (c, p) => Object.assign(candidate(p.id), { decision: (c.body as { decision: string | null }).decision }),
  'PUT /candidates/:id/consent': (c, p) => {
    const { consent } = c.body as { consent: 'unknown' | 'given' | 'withdrawn' }
    if (consent === 'withdrawn') { drop(db.candidates, p.id); return null }
    return Object.assign(candidate(p.id), { consent })
  },
  'POST /candidates/:id/reanalyze': (_, p) => Object.assign(candidate(p.id), { stale: false }),
  'POST /candidates/:id/second-opinion': (_, p) => {
    const cand = candidate(p.id)
    must(cand.analysis).result.second_opinion = newSecondOpinion()
    return cand
  },
  'GET /candidates/:id/chat': () => db.chat,
  'POST /candidates/:id/chat': (c) => {
    db.chat = [...db.chat, { role: 'user', text: (c.body as { message: string }).message, at: NOW }, { role: 'assistant', text: 'Проверьте срок работы в «Веге».', at: NOW, model: 'GigaChat-2' }]
    return db.chat
  },
  'DELETE /candidates/:id/chat': () => { db.chat = []; return reply(204) },
  'GET /candidates/:id/analyses': () => db.analyses,
  'GET /candidates/:id/history': () => db.history,
  'POST /candidates/:id/contacts': () => ({ contacts: db.contacts }),

  'GET /today': () => db.today,
  'GET /organization': () => db.organization,
  'PATCH /organization': (c) => Object.assign(db.organization, c.body),
  'GET /audit': () => db.audit,
  'GET /organization/security': () => db.security,
  'PATCH /organization/security': (c) => { db.security = { ...db.security, ...(c.body as object) }; return db.security },
  'GET /reports/analytics': () => db.analytics,

  'GET /ai/settings': () => db.ai,
  'PUT /ai/settings': (c) => { db.ai = { ...db.ai, ...(c.body as object), source: 'organization' }; return db.ai },
  'POST /ai/providers': (c) => { const provider = { ...newProvider('p9'), ...(c.body as object) }; db.ai.providers.push(provider); return provider },
  'PUT /ai/providers/:id': (c, p) => Object.assign(find(db.ai.providers, p.id), c.body),
  'DELETE /ai/providers/:id': (_, p) => { drop(db.ai.providers, p.id); return reply(204) },
  'GET /ai/providers/:id/models': () => db.models,
  'POST /ai/providers/:id/test': () => ({ ok: true, message: 'Отвечает, 0,8 с' }),
  'GET /ai/catalog': () => db.catalog,
  'POST /ai/quick-connect': () => db.quickConnect,
  'GET /ai/status': () => db.aiStatus,
  'GET /ai/budget': () => db.budget,
  'GET /ai/pricing': () => ({
    checked: '2026-12-30', approximate: true, preset: 'economy', analysis_role: 'fast',
    requests: [{ id: 'analyze', tokens_in: 2500, tokens_out: 1200 }],
    reference: [{ model: 'GigaChat-2', provider: 'GigaChat', in: 65, out: 65, url: 'https://developers.sber.ru', costs: { analyze: 0.24 } }],
    selected: [],
  }),
  'GET /ai/usage': () => db.usage,

  'GET /sources/catalog': () => db.sourceCatalog,
  'GET /sources': () => db.sources,
  'POST /sources': (c) => { const source = { ...newSource('s9'), ...(c.body as object), connected: false, status: 'disconnected' as const }; db.sources.push(source); return source },
  'PUT /sources/:id': (c, p) => Object.assign(find(db.sources, p.id), c.body),
  'DELETE /sources/:id': (_, p) => { drop(db.sources, p.id); return reply(204) },
  'GET /sources/enabled': () => db.sources.filter((s) => s.enabled).map((s) => ({ id: s.id, kind: s.kind, title: s.title, name: s.name,
    connected: s.connected, status: s.status, status_error: s.status_error, default_area: s.options.default_area, contacts: s.options.contacts })),
  'POST /sources/:id/connect': () => ({ url: 'https://hh.ru/oauth/authorize?state=hra1.x' }),
  'POST /sources/:id/check': (_, p) => Object.assign(find(db.sources, p.id), { status: 'ok', status_error: '' }),
  'POST /sources/:id/disconnect': (_, p) => Object.assign(find(db.sources, p.id), { connected: false, status: 'disconnected' }),
  'POST /sources/oauth/complete': () => Object.assign(must(db.sources[0]), { connected: true, status: 'ok' }),
  'POST /vacancies/:id/sources/:sid/search': (c) => ({ ...db.found, page: (c.body as { page: number }).page }),
  'POST /vacancies/:id/sources/:sid/import': (c) => ({ candidates: (c.body as { ids: string[] }).ids.map((id) => ({ ...newCandidate(id, 'Импорт Площадкин'), source: 'hh' })), errors: [] }),

  'GET /transfer': () => db.transfer,
  'POST /transfer': (c) => { db.transfer = { ...db.transfer, state: 'running', server: (c.body as { server_url: string }).server_url, vacancies_total: 2, candidates_total: 5 }; return db.transfer },
}

// Точный адрес важнее шаблона: /users/invites — не /users/:id.
function match(key: string, method: string, path: string): Params | null {
  const [m, pattern = ''] = key.split(' ')
  if (m !== method) return null
  const want = pattern.split('/'), got = path.split('/')
  if (want.length !== got.length) return null
  const params: Params = {}
  for (const [i, part] of want.entries()) {
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(must(got[i]))
    else if (part !== got[i]) return null
  }
  return params
}
function route(method: string, path: string): [Handler, Params] | null {
  const all = [...extra.entries(), ...Object.entries(ROUTES)]
  for (const exact of [true, false]) {
    for (const [key, f] of all) {
      const params = key.includes(':') === !exact ? match(key, method, path) : null
      if (params) return [f, params]
    }
  }
  return null
}

export const server = {
  get db() { return db },
  /** Запросы, на которые сервер не умеет отвечать: тест с ними не проходит. */
  unexpected: [] as string[],
  reset() { db = newDatabase(); extra = new Map(); calls = []; this.unexpected.length = 0 },
  /** Другой ответ на один адрес: server.on('GET /today', () => reply(500, 'Сбой')). */
  on(key: string, f: Handler) { extra.set(key, f) },
  /** Сделанные запросы: calls('PUT /me/prefs'). Без аргумента — все. */
  calls(key?: string): Call[] { return key ? calls.filter((c) => match(key, c.method, c.path)) : calls },
  /** Тело последнего запроса на адрес. */
  sent(key: string): unknown { return this.calls(key).at(-1)?.body },
  fetch: async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input), 'http://localhost')
    const method = init.method ?? 'GET'
    const path = url.pathname.replace(/^\/api/, '')
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    const call = { method, path, query: url.searchParams, body, headers: new Headers(init.headers) }
    calls.push(call)
    const hit = route(method, path)
    if (!hit) { server.unexpected.push(`${method} ${path}`); return Response.json({ detail: 'Нет такого адреса' }, { status: 404 }) }
    let out: unknown
    try { out = await hit[0](call, hit[1]) } catch (e) { if (!(e instanceof Reply)) throw e; out = e }
    if (out instanceof Response) return out
    const response = out instanceof Reply ? out : new Reply(200, out)
    return response.status === 204 ? new Response(null, { status: 204 }) : Response.json(structuredClone(response.body ?? null), { status: response.status })
  },
}

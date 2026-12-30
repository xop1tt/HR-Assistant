import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, setUnauthorizedHandler } from '../src/api'
import { crashQueue } from '../src/crash'
import { reply, server } from './support/server'
import { must } from './support/must'
import { noop } from '../src/noop'

describe('запросы к серверу', () => {
  it('помечает запрос защитой от CSRF и временем простоя', async () => {
    vi.useFakeTimers({ now: Date.now() })
    window.dispatchEvent(new Event('keydown'))
    vi.advanceTimersByTime(90_000)
    await api.me()
    const { headers } = must(server.calls('GET /auth/me')[0])
    expect(headers.get('X-Requested-With')).toBe('hra')
    expect(headers.get('X-HRA-Idle')).toBe('90')
  })
  it('передаёт текст ошибки сервера и код ответа', async () => {
    server.on('GET /vacancies', () => reply(403, 'Нет доступа'))
    const error = await api.vacancies().catch((x: unknown) => x)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ message: 'Нет доступа', status: 403 })
  })
  it('ответ без JSON не прячет код ошибки', async () => {
    server.on('GET /vacancies', () => new Response('<html>502</html>', { status: 502 }))
    await expect(api.vacancies()).rejects.toThrow('Ошибка 502')
  })
  it('о завершённом сеансе сообщает один раз, но не при входе', async () => {
    const out = vi.fn()
    setUnauthorizedHandler(out)
    server.on('GET /vacancies', () => reply(401, 'Сеанс истёк'))
    await api.vacancies().catch(noop)
    await api.login('a', 'b').catch(noop)
    expect(out).toHaveBeenCalledExactlyOnceWith('Сеанс истёк')
  })
  it('отчёт о сбое сервера попадает в очередь', async () => {
    server.on('GET /vacancies', () => reply(500, { detail: 'Сбой', crash: { kind: 'api', version: '0.6.4', os: 'Linux', type: 'KeyError', frames: ['app.main:10'] } }))
    await api.vacancies().catch(noop)
    expect(crashQueue()).toMatchObject([{ kind: 'api', type: 'KeyError', frames: ['app.main:10'] }])
  })
  it('собирает адреса для скачивания', () => {
    expect(api.matrixXlsxUrl('v1')).toBe('/api/vacancies/v1/matrix.xlsx')
    expect(api.matrixXlsxUrl('v1', ['a', 'b/c'])).toBe('/api/vacancies/v1/matrix.xlsx?ids=a,b%2Fc')
    expect(api.auditExportUrl('2026-01-01', '')).toBe('/api/audit/export?date_from=2026-01-01')
  })
  it('необязательные отборы попадают в адрес, только когда заданы', async () => {
    await api.analytics(30)
    await api.analytics(7, 'v1')
    expect(server.calls('GET /reports/analytics').map((c) => c.query.toString())).toEqual(['days=30', 'days=7&vacancy_id=v1'])
    await api.aiUsageMonth('2026-05')
    expect(must(server.calls('GET /ai/usage')[0]).query.get('month')).toBe('2026-05')
  })
})

import { inBackground } from './inBackground'
import { tr } from './i18n'
import { desktopCommand, desktopState, isDesktop } from './desktop'

// Отчёты о сбоях. Устроено как в Customers: программа сама собирает отчёт и показывает его, а отправляет человек —
// обращением на GitHub со своей учётной записи. Ключей и своего сервера для приёма нет.
//
// Обращения публичные, поэтому в отчёт не идут тексты ошибок (в них бывают строки резюме, пути и ключи): только вид
// ошибки и места в коде. Из ошибок интерфейса берутся только стандартные сообщения без значений.

export interface CrashReport { kind: string; version: string; os: string; type: string; frames: string[] }

const ISSUE_URL = 'https://github.com/xop1tt/HR-Assistant/issues/new'
const MAX_URL = 7000 // длинные адреса GitHub не принимает
const MAX_PER_SESSION = 3
const KINDS: Record<string, string> = {
  ui: tr('интерфейс'), api: tr('запрос к серверу'), job: tr('фоновая задача'), start: tr('запуск движка'), desktop: tr('программа для Windows'),
}

// ---------- Очередь отчётов, о которых ещё не спросили ----------
let queue: CrashReport[] = []
const seen = new Set<string>()
const listeners = new Set<() => void>()
export const crashQueue = () => queue
export const onCrash = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
const change = (next: CrashReport[]) => { queue = next; listeners.forEach((f) => f()) }

/** Добавить отчёт из любого источника. Лишние поля и всё, что не похоже на имя в коде, отбрасываются. */
export function addCrash(raw: unknown) {
  const report = clean(raw)
  if (!report) return
  const key = crashTitle(report)
  if (seen.has(key) || seen.size >= MAX_PER_SESSION) return
  seen.add(key)
  change([...queue, report])
}
const forgetSaved = () => { if (desktopState()?.crashes?.length) inBackground(desktopCommand('crashes-clear')) }
export function dropCrash() {
  change(queue.slice(1))
  if (!queue.length) forgetSaved()
}
export function dropAll() { change([]); forgetSaved() }

/** Отчёты о прошлых сбоях, которые сохранила программа (движок не запустился, фоновая задача, сама программа). */
let savedLoaded = false
export async function loadSaved() {
  if (!isDesktop() || savedLoaded) return
  savedLoaded = true
  if (await desktopCommand('crashes')) return // программа старой версии
  desktopState()?.crashes?.forEach(addCrash)
  if (!queue.length) forgetSaved()
}
const CODE = /^[\w .,:;<>()[\]'`/#&+-]{1,160}$/
function clean(raw: unknown): CrashReport | null {
  const report = raw as Partial<CrashReport> | null
  if (!report || typeof report !== 'object' || !Array.isArray(report.frames)) return null
  const safe = (v: unknown) => (typeof v === 'string' && CODE.test(v) ? v : '')
  return {
    kind: report.kind && report.kind in KINDS ? report.kind : 'ui', version: safe(report.version), os: safe(report.os), type: safe(report.type) || 'Error',
    frames: report.frames.map(safe).filter(Boolean).slice(0, 60),
  }
}

// ---------- Ошибки интерфейса ----------
const ERROR_NAMES = new Set(['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'EvalError'])
const ID = '[A-Za-z_$][\\w$.]{0,60}'
const SAFE_MESSAGES = [
  /^Cannot (?:read|set) properties of (?:undefined|null)/, // без имени свойства: ключом могут быть данные
  new RegExp(`^${ID} is not (?:a function|defined|iterable|a constructor)$`),
  /^Minified React error #\d+/,
  /^Maximum call stack size exceeded$/,
]

export function reportOf(e: unknown): CrashReport | null {
  if (!(e instanceof Error) || !ERROR_NAMES.has(e.name)) return null
  // Только наши файлы: ошибки расширений браузера и обрывы связи («Failed to fetch») сюда не попадают.
  const frames = [...(e.stack ?? '').matchAll(/\/((?:assets|src)\/[\w./-]+)(?:\?[\w=&.]*)?:(\d+):(\d+)/g)].map((m) => `${m[1]}:${m[2]}:${m[3]}`)
  if (!frames.length || /fetch|network|load failed/i.test(e.message)) return null
  const known = SAFE_MESSAGES.map((re) => re.exec(e.message)?.[0]).find(Boolean)
  const ua = navigator.userAgent
  return {
    kind: 'ui', version: desktopState()?.app_version ?? '',
    os: [/Windows NT [\d.]+|Mac OS X|Android|Linux/.exec(ua)?.[0], /(?:Edg|Firefox|Chrome|Version)\/\d+/.exec(ua)?.[0]].filter(Boolean).join(' '),
    type: known ? `${e.name}: ${known}` : e.name, frames: frames.slice(0, 20),
  }
}

export function watchCrashes() {
  window.addEventListener('error', (e) => addCrash(reportOf(e.error)))
  window.addEventListener('unhandledrejection', (e) => addCrash(reportOf(e.reason)))
}

// ---------- Текст и ссылка ----------
export function crashTitle(r: CrashReport): string {
  // Место в нашем коде понятнее, чем в библиотеке; ближе к ошибке — в конце у Python и в начале у остальных.
  const own = r.frames.filter((f) => /^(app\.|assets\/|src\/)/.test(f))
  const at = r.kind === 'api' || r.kind === 'job' || r.kind === 'start' ? own.at(-1) ?? r.frames.at(-1) : own[0] ?? r.frames[0]
  return tr`Сбой: ${r.type}${at ? tr` в ${at}` : ''}`
}

export function crashText(r: CrashReport): string {
  return [
    tr`Версия: ${r.version || tr('не определена')}`, tr`Где: ${KINDS[r.kind]}`, tr`Система: ${r.os || tr('не определена')}`, tr`Ошибка: ${r.type}`,
    tr('Места в коде:'), ...r.frames.map((f) => `  ${f}`),
  ].join('\n')
}

/** Новое обращение на GitHub с заполненной формой .github/ISSUE_TEMPLATE/crash.yml. */
export function crashIssueUrl(r: CrashReport): string {
  const url = (frames: string[]) => `${ISSUE_URL}?${new URLSearchParams({ template: 'crash.yml', title: crashTitle(r), report: crashText({ ...r, frames }) })}`
  let frames = r.frames
  while (frames.length && url(frames).length > MAX_URL) frames = frames.slice(0, -1)
  return url(frames)
}

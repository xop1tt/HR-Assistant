// Проверка перевода интерфейса (npm run build): каждый текст из tr() и plural() есть в src/i18n.en.ts,
// лишних записей там нет, а русский текст в коде не остался без перевода.
// Заодно сверяет «Помощь»: ответы есть на двух языках, а каждая ссылка ведёт к настройке, которая есть в программе.
// node scripts/check-i18n.mjs --list печатает тексты без перевода.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseSync } from 'vite'

const SRC = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')
const RU = /[А-Яа-яЁё]/
// Русский текст здесь — данные: словари, подсказки в двух языках, названия языков.
const SKIP = new Set(['i18n.ts', 'i18n.en.ts', 'help.ts', 'help.en.ts', 'helpdesk.ts', 'helpdesk.en.ts', 'helpSearch.ts', 'components/LangSwitch.tsx'])
// Имя владельца по умолчанию приходит с сервера и сравнивается как есть.
const DATA = new Set(['Владелец'])

const used = new Map(), loose = []
const files = readdirSync(SRC, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f))
const parse = (f) => {
  const code = readFileSync(join(SRC, f), 'utf8')
  const { program, errors } = parseSync(f, code)
  if (errors.length) throw new Error(`${f}: ${errors[0].message}`)
  return { program, line: (pos) => code.slice(0, pos).split('\n').length }
}
const cooked = (q) => q.quasis.map((x) => x.value.cooked)
const joined = (parts) => parts.reduce((a, p, i) => `${a}{${i - 1}}${p}`)

for (const f of files) {
  const name = relative('.', f).replaceAll('\\', '/')
  if (SKIP.has(name)) continue
  const { program, line } = parse(f)
  const note = (key, n) => { if (!used.has(key)) used.set(key, `${name}:${line(n.start)}`) }
  const walk = (n, parent) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach((x) => walk(x, parent)); return }
    if (n.type === 'CallExpression' && n.callee.name === 'tr' && n.arguments[0]?.type === 'Literal') { note(n.arguments[0].value, n); return }
    if (n.type === 'TaggedTemplateExpression' && n.tag.name === 'tr') { note(joined(cooked(n.quasi)), n); walk(n.quasi.expressions, n); return }
    if (n.type === 'CallExpression' && n.callee.name === 'plural') { note(n.arguments.slice(1).map((a) => a.value).join('|'), n); walk(n.arguments[0], n); return }
    const text = n.type === 'Literal' && typeof n.value === 'string' ? n.value : n.type === 'JSXText' ? n.value : n.type === 'TemplateLiteral' ? cooked(n).join('') : ''
    if (RU.test(text) && !(DATA.has(text) && parent?.type === 'ArrayExpression')) loose.push(`${name}:${line(n.start)}: ${text.trim().slice(0, 80)}`)
    for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') walk(n[k], n)
  }
  walk(program)
}

const dictionary = (f, variable) => {
  const map = new Map()
  for (const s of parse(f).program.body) {
    const found = (s.declaration ?? s).declarations?.find((x) => x.id.name === variable)
    if (found) for (const p of (found.init.expression ?? found.init).properties) map.set(p.key.value ?? p.key.name, p.value.value)
  }
  return map
}
const en = dictionary('i18n.en.ts', 'EN')
const holes = (s) => (s.match(/\{\d+\}/g) ?? []).toSorted().join()
const missing = [...used].filter(([k]) => !en.has(k))
const extra = [...en.keys()].filter((k) => !used.has(k))
const broken = [...en].filter(([k, v]) => !v || RU.test(v) || [...new Set(holes(v).split(','))].some((h) => h && !k.includes(h))).map(([k]) => k)
const [ruHelp, enHelp] = [dictionary('help.ts', 'RU'), dictionary('help.en.ts', 'EN')]
const help = [...ruHelp.keys()].filter((k) => !enHelp.get(k) || RU.test(enHelp.get(k)))

// ---------- «Помощь»: helpdesk.ts, helpTargets.ts, components/Help.tsx ----------
const props = (n) => (n.type === 'ObjectExpression' ? n.properties : n.expression ? props(n.expression) : [])
const table = (f, variable) => {
  for (const s of parse(f).program.body) {
    const found = (s.declaration ?? s).declarations?.find((x) => x.id.name === variable)
    if (found) return props(found.init)
  }
  return []
}
const keyOf = (p) => p.key.value ?? p.key.name
const textOf = (n) => (n.type === 'TemplateLiteral' ? cooked(n).join('') : n.value)
const answers = (f, v) => new Map(table(f, v).map((p) => [keyOf(p), Object.fromEntries(props(p.value).map((x) => [keyOf(x), textOf(x.value)]))]))
const [ruDesk, enDesk] = [answers('helpdesk.ts', 'RU'), answers('helpdesk.en.ts', 'EN')]
const source = files.map((f) => readFileSync(join(SRC, f), 'utf8')).join('\n')
const anchored = (a) => new RegExp(`(?:anchor|data-set)="${a}"`).test(source)
const targets = new Set(table('helpTargets.ts', 'TARGETS').map(keyOf))
const pages = new Set(table('helpTargets.ts', 'PAGES').map(keyOf))
const links = (a) => [...a.matchAll(/\[\[([^[\]|]+)\|([^[\]|]+)\]\]/g)].map((m) => [m[1], m[2]])
const topics = readFileSync(join(SRC, 'components/Help.tsx'), 'utf8').match(/const TOPICS[\s\S]+?\n\]/)[0]
const listed = [...topics.matchAll(/items: \[(.+?)\]/g)].flatMap((m) => [...m[1].matchAll(/'(.+?)'/g)].map((x) => x[1]))
const desk = []
for (const [id, ru] of ruDesk) {
  const eng = enDesk.get(id)
  if (listed.filter((x) => x === id).length !== 1) desk.push(`${id}: ответ должен быть ровно в одной теме (Help.tsx)`)
  if (topics.includes(`id: '${id}'`)) desk.push(`${id}: так же называется тема`)
  if (!eng) { desk.push(`${id}: нет перевода`); continue }
  if (RU.test(eng.q + eng.k + eng.a.replace(/\[\[wiki:.+?\|/g, '['))) desk.push(`${id}: русские буквы в переводе`)
  const [a, b] = [links(ru.a), links(eng.a)]
  const same = (x, y) => x.toSorted().join() === y.toSorted().join()
  if (!same(a.map((x) => x[0]), b.map((x) => x[0]))) desk.push(`${id}: в переводе другие ссылки`)
  const inlined = (t) => [...t.matchAll(/^@(.+)$/gm)].map((m) => m[1])
  if (!same(inlined(ru.a), inlined(eng.a))) desk.push(`${id}: в переводе другие подсказки «@»`)
  for (const k of inlined(ru.a)) if (!ruHelp.has(k)) desk.push(`${id}: нет подсказки «@${k}»`)
  for (const [to, label] of a) {
    if (to.startsWith('wiki:') || to === 'issues' || to === 'source') continue
    if (to.startsWith('?')) { if (!ruDesk.has(to.slice(1))) desk.push(`${id}: нет ответа «${to}»`); continue }
    if (to.startsWith('page:')) { if (!pages.has(to.slice(5))) desk.push(`${id}: нет страницы «${to}»`); continue }
    if (!targets.has(to)) { desk.push(`${id}: нет настройки «${to}» в helpTargets.ts`); continue }
    // Название в ссылке — слово в слово как в программе.
    if (!used.has(label)) desk.push(`${id}: в программе нет названия «${label}»`)
    else if (!b.some((x) => x[0] === to && x[1] === en.get(label))) desk.push(`${id}: в переводе «${label}» должно быть «${en.get(label)}»`)
  }
}
const spare = [...readFileSync(join(SRC, 'helpTargets.ts'), 'utf8').matchAll(/anchor: '(.+?)'/g)].map((m) => m[1])
for (const a of new Set([...targets.keys(), ...spare])) if (!anchored(a)) desk.push(`helpTargets.ts: в программе нет anchor="${a}"`)

const report = [
  ['Нет перевода в src/i18n.en.ts', missing.map(([k, at]) => `${at}: ${k}`)],
  ['Русский текст в коде без tr()', loose],
  ['Лишние записи в src/i18n.en.ts', extra],
  ['Пустой перевод, русские буквы или неизвестная подстановка', broken],
  ['Нет перевода подсказки в src/help.en.ts', help],
  ['Ошибки в «Помощи»', desk],
].filter(([, list]) => list.length)
if (process.argv.includes('--list')) {
  process.stdout.write(`${JSON.stringify(missing.map(([k]) => k), null, 1)}\n`)
} else if (report.length) {
  for (const [title, list] of report) process.stderr.write(`${title}: ${list.length}\n  ${list.join('\n  ')}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`Перевод: ${used.size} текстов, ${ruHelp.size} подсказок, ${ruDesk.size} ответов «Помощи» — всё на месте.\n`)
}

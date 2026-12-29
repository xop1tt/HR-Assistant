// Проверка перевода интерфейса (npm run build): каждый текст из tr() и plural() есть в src/i18n.en.ts,
// лишних записей там нет, а русский текст в коде не остался без перевода.
// node scripts/check-i18n.mjs --list печатает тексты без перевода.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseSync } from 'vite'

const SRC = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')
const RU = /[А-Яа-яЁё]/
// Русский текст здесь — данные: словари, подсказки в двух языках, названия языков.
const SKIP = new Set(['i18n.ts', 'i18n.en.ts', 'help.ts', 'help.en.ts', 'components/LangSwitch.tsx'])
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
  const use = (key, n) => { if (!used.has(key)) used.set(key, `${name}:${line(n.start)}`) }
  const walk = (n, parent) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach((x) => walk(x, parent)); return }
    if (n.type === 'CallExpression' && n.callee.name === 'tr' && n.arguments[0]?.type === 'Literal') { use(n.arguments[0].value, n); return }
    if (n.type === 'TaggedTemplateExpression' && n.tag.name === 'tr') { use(joined(cooked(n.quasi)), n); walk(n.quasi.expressions, n); return }
    if (n.type === 'CallExpression' && n.callee.name === 'plural') { use(n.arguments.slice(1).map((a) => a.value).join('|'), n); walk(n.arguments[0], n); return }
    const text = n.type === 'Literal' && typeof n.value === 'string' ? n.value : n.type === 'JSXText' ? n.value : n.type === 'TemplateLiteral' ? cooked(n).join('') : ''
    if (RU.test(text) && !(DATA.has(text) && parent?.type === 'ArrayExpression')) loose.push(`${name}:${line(n.start)}: ${text.trim().slice(0, 80)}`)
    for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') walk(n[k], n)
  }
  walk(program)
}

const dictionary = (f, variable) => {
  const map = new Map()
  for (const s of parse(f).program.body) {
    const d = (s.declaration ?? s).declarations?.find((x) => x.id.name === variable)
    if (d) for (const p of (d.init.expression ?? d.init).properties) map.set(p.key.value ?? p.key.name, p.value.value)
  }
  return map
}
const en = dictionary('i18n.en.ts', 'EN')
const holes = (s) => (s.match(/\{\d+\}/g) ?? []).sort().join()
const missing = [...used].filter(([k]) => !en.has(k))
if (process.argv.includes('--list')) { console.log(JSON.stringify(missing.map(([k]) => k), null, 1)); process.exit(0) }
const extra = [...en.keys()].filter((k) => !used.has(k))
const broken = [...en].filter(([k, v]) => !v || RU.test(v) || [...new Set(holes(v).split(','))].some((h) => h && !k.includes(h))).map(([k]) => k)
const [ruHelp, enHelp] = [dictionary('help.ts', 'RU'), dictionary('help.en.ts', 'EN')]
const help = [...ruHelp.keys()].filter((k) => !enHelp.get(k) || RU.test(enHelp.get(k)))

const report = [
  ['Нет перевода в src/i18n.en.ts', missing.map(([k, at]) => `${at}: ${k}`)],
  ['Русский текст в коде без tr()', loose],
  ['Лишние записи в src/i18n.en.ts', extra],
  ['Пустой перевод, русские буквы или неизвестная подстановка', broken],
  ['Нет перевода подсказки в src/help.en.ts', help],
].filter(([, list]) => list.length)
for (const [title, list] of report) console.error(`${title}: ${list.length}\n  ${list.join('\n  ')}`)
if (report.length) process.exit(1)
console.log(`Перевод: ${used.size} текстов, ${ruHelp.size} подсказок — всё на месте.`)

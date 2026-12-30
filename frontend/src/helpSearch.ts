// Поиск по ответам «Помощи»: целиком в программе, без интернета. Понимает словоформы («лимита» — «лимит»),
// ё и е, опечатку в длинном слове и набор в чужой раскладке («gfhjkm» — «пароль»).
export type Doc = { id: string; title: string; words: string; text: string }

const STOP = new Set(('а в во и из к как ко ли на не о об от по при с со у что чтобы это где или для за мне мой моя мои я же бы сколько почему '
  + 'a an and are be can do does for how i in is it my of on or the to what when where why with').split(' '))
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е')
const split = (s: string) => norm(s).match(/[\p{L}\p{N}]+/gu) ?? []

// Грубая основа слова: общее начало всех форм. Точность не нужна, лишнее отсеет порядок результатов.
const RU_END = /(?:иями|ями|ами|ого|его|ому|ему|ыми|ими|ться|тся|ешь|ишь|ете|ите|ают|яют|ают|ует|ить|ать|ять|еть|ния|ний|нию|ние|ию|ия|ий|ый|ой|ая|яя|ое|ее|ые|ие|ую|юю|ом|ем|ам|ям|ах|ях|ов|ев|ей|ым|им|ых|их|ет|ит|ут|ют|ат|ят|ть|а|я|о|е|ы|и|у|ю|ь|й)$/
const EN_END = /(?:ations?|ings?|ed|es|s|e)$/
export function stem(w: string): string {
  if (w.length < 4) return w
  const cut = w.replace(/[а-я]/.test(w) ? RU_END : EN_END, '')
  // Не короче четырёх букв (для слова из четырёх — трёх), иначе «стоит» найдёт и «столбцы».
  const min = Math.min(4, w.length - 1)
  return cut.length >= min ? cut : w.slice(0, min)
}

const EN_KEYS = "`qwertyuiop[]asdfghjkl;'zxcvbnm,.", RU_KEYS = 'ёйцукенгшщзхъфывапролджэячсмитьбю'
const swap = (s: string) => [...s.toLowerCase()].map((c) => {
  const en = EN_KEYS.indexOf(c), ru = RU_KEYS.indexOf(c)
  return en >= 0 ? RU_KEYS[en] : ru >= 0 ? EN_KEYS[ru] : c
}).join('')

/** Отличаются не больше чем одной буквой: лишней, пропущенной, другой или соседние переставлены. */
function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const restA = a.slice(i), restB = b.slice(i)
  return restA.slice(1) === restB.slice(1) || restA === restB.slice(1) || restA.slice(1) === restB || (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
}

type Index = { doc: Doc; title: string[]; words: string[]; text: string[] }
const cache = new WeakMap<Doc[], Index[]>()
function indexOf(docs: Doc[]): Index[] {
  let ix = cache.get(docs)
  if (!ix) cache.set(docs, ix = docs.map((doc) => ({ doc, title: split(doc.title), words: split(doc.words), text: split(doc.text) })))
  return ix
}

export function queryStems(q: string): string[] {
  const all = split(q)
  const main = all.filter((w) => !STOP.has(w))
  return [...new Set((main.length ? main : all).map(stem))]
}

export type Found = { ids: string[]; stems: string[] }
export function search(docs: Doc[], q: string): Found {
  const run = (stems: string[], fuzzy: boolean): string[] => {
    if (!stems.length) return []
    const hit = (list: string[], s: string) => list.some((w) => w.startsWith(s) || (fuzzy && s.length >= 4 && near(stem(w), s)))
    const rows = indexOf(docs).map((x) => {
      let score = 0, found = 0
      for (const s of stems) {
        const points = (hit(x.title, s) ? 10 : 0) + (hit(x.words, s) ? 6 : 0) + (hit(x.text, s) ? 2 : 0)
        if (points) { score += points; found++ }
      }
      return { id: x.doc.id, score, found }
    })
    // Сначала ответы, где есть все слова запроса; если таких нет — где есть большая часть.
    const best = Math.max(0, ...rows.map((r) => r.found))
    if (!best || best < stems.length / 2) return []
    return rows.filter((r) => r.found === best).toSorted((a, b) => b.score - a.score).map((r) => r.id)
  }
  for (const text of [q, swap(q)]) {
    const stems = queryStems(text)
    const ids = run(stems, false)
    if (ids.length) return { ids, stems }
  }
  const stems = queryStems(q)
  return { ids: run(stems, true), stems }
}

/** Куски текста, где совпавшие слова отмечены: для подсветки. */
export function marks(text: string, stems: string[]): { text: string; hit: boolean }[] {
  if (!stems.length) return [{ text, hit: false }]
  return text.split(/([\p{L}\p{N}]+)/u).filter(Boolean).map((part) => ({ text: part, hit: stems.some((s) => norm(part).startsWith(s)) }))
}

/** Начало ответа вокруг первого совпадения. */
export function snippet(text: string, stems: string[], size = 150): string {
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)]
  const at = words.find((m) => stems.some((s) => norm(m[0]).startsWith(s)))?.index ?? 0
  let from = at > size / 2 ? text.lastIndexOf(' ', at - size / 3) + 1 : 0
  if (from < 0) from = 0
  let to = from + size >= text.length ? text.length : text.lastIndexOf(' ', from + size)
  if (to <= at) to = Math.min(text.length, from + size)
  return (from > 0 ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '')
}

import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { missing } from '../access'
import { HELP } from '../help'
import { ANSWERS, type AnswerId } from '../helpdesk'
import { marks, search, snippet, type Doc } from '../helpSearch'
import { PAGES, TARGETS, WHY } from '../helpTargets'
import { tr } from '../i18n'
import { keyed } from '../keys'
import type { Route } from '../router'
import type { User } from '../types'
import { plural } from '../ui'
import { Icon, type IconName } from './Icon'
import { SOURCE_LINK } from './TopBar'

// Раздел «Помощь» в настройках: поиск по ответам, темы и сами ответы. Тексты и их разметка — в helpdesk.ts,
// куда ведут ссылки — в helpTargets.ts. Открытая тема или ответ — в адресе, поэтому работает «назад».
// Имена тем не совпадают с именами ответов: в адресе они стоят на одном месте.
type Topic = { id: string; title: string; icon: IconName; items: AnswerId[] }
const TOPICS: Topic[] = [
  { id: 'begin', title: tr('Начало работы'), icon: 'home', items: ['start', 'today', 'find', 'keys'] },
  { id: 'jobs', title: tr('Вакансии'), icon: 'brief', items: ['vac-new', 'vac-reqs', 'vac-edit', 'vac-copy', 'vac-overview'] },
  { id: 'resumes', title: tr('Резюме'), icon: 'file', items: ['upload', 'upload-fail', 'boards-search', 'boards-connect', 'contacts'] },
  { id: 'scoring', title: tr('Оценка ИИ'), icon: 'pulse', items: ['score', 'verdict', 'statuses', 'wrong', 'no-analysis', 'chat', 'report'] },
  { id: 'decisions', title: tr('Решения и сравнение'), icon: 'triage', items: ['decide', 'triage', 'matrix', 'list', 'excel', 'reports'] },
  { id: 'neural', title: tr('Подключение ИИ и расходы'), icon: 'chip', items: ['ai-connect', 'ai-models', 'ai-down', 'ai-budget', 'ai-tokens'] },
  { id: 'entry', title: tr('Учётная запись и вход'), icon: 'user', items: ['password-change', 'password-lost', 'two-factor', 'recovery', 'sign-out'] },
  { id: 'team', title: tr('Сотрудники и доступ'), icon: 'org', items: ['invite', 'roles', 'user-off', 'team-security'] },
  { id: 'records', title: tr('Данные и закон'), icon: 'shield', items: ['privacy', 'storage', 'retention', 'consent', 'audit', 'transfer'] },
  { id: 'program', title: tr('Программа и внешний вид'), icon: 'monitor', items: ['look', 'readable', 'language', 'unsaved', 'updates', 'tray', 'crash', 'server-fail', 'more'] },
]
const OFTEN: AnswerId[] = ['start', 'upload', 'score', 'no-analysis', 'decide']
const WIKI = `${SOURCE_LINK}/wiki`

const LINK = /\[\[([^[\]|]+)\|([^[\]|]+)\]\]/g
const lines = (id: AnswerId) => ANSWERS[id].a.split('\n').flatMap((l) => (l.startsWith('@') ? HELP[l.slice(1) as keyof typeof HELP].split('\n') : [l]))
const DOCS: Doc[] = TOPICS.flatMap((t) => t.items.map((id) => ({
  id, title: ANSWERS[id].q, words: `${ANSWERS[id].k} ${t.title}`,
  text: lines(id).join(' ').replace(LINK, '$2').replaceAll('**', '').replace(/(^| )(?:-|\d\.) /g, '$1'),
})))

export function Help({ user, focus, go, query, onQuery, onJump }: {
  user: User; focus?: string; go: (r: Route, replace?: boolean) => void
  query: string; onQuery: (q: string) => void; onJump: (from: AnswerId) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const article = focus && focus in ANSWERS ? focus as AnswerId : undefined
  const topic = TOPICS.find((t) => t.id === focus || t.items.some((x) => x === article))
  const found = useMemo(() => (query.trim() ? search(DOCS, query) : null), [query])
  const to = (id?: string, replace = false) => go({ page: 'settings', section: 'help', focus: id }, replace)

  // Открытый ответ всегда виден: и по ссылке, и когда выше закрылся другой.
  useEffect(() => {
    if (article) root.current?.querySelector(`#help-${article}`)?.scrollIntoView({ block: 'nearest' })
    else root.current?.closest('.settings-content')?.scrollTo({ top: 0 })
  }, [article, topic?.id])

  // Первый Esc очищает поиск, второй закрывает настройки. Обработчик свой, не React: окно ловит Esc раньше него.
  useEffect(() => {
    const el = input.current
    if (!el || !query) return undefined
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onQuery('') } }
    el.addEventListener('keydown', esc)
    return () => el.removeEventListener('keydown', esc)
  }, [query, onQuery])

  const list = (ids: AnswerId[], stems: string[]) => (
    <div className="help-list">
      {DOCS.filter((d) => ids.includes(d.id as AnswerId)).toSorted((a, b) => ids.indexOf(a.id as AnswerId) - ids.indexOf(b.id as AnswerId)).map((doc) => {
        const id = doc.id as AnswerId
        const on = id === article
        return (
          <section key={id} id={`help-${id}`} className={on ? 'help-item on' : 'help-item'}>
            <h3><button type="button" className="help-q" aria-expanded={on} onClick={() => to(on ? (found ? undefined : topic?.id) : id, true)}>
              <span><Marked text={doc.title} stems={stems} /></span><Icon name="expand" /></button></h3>
            {!on && stems.length > 0 && <p className="help-snip"><Marked text={snippet(doc.text, stems)} stems={stems} /></p>}
            {on && <Body id={id} user={user} stems={stems} go={go} onJump={onJump} onArticle={(x) => { onQuery(''); to(x) }} />}
          </section>
        )
      })}
    </div>
  )
  const wiki = <a className="help-link" href={WIKI} target="_blank" rel="noreferrer">{tr('документация на GitHub')}<Icon name="external" /></a>

  return (
    <div className="help" ref={root}>
      <div className="help-search">
        <Icon name="search" />
        <input ref={input} type="text" role="searchbox" value={query} maxLength={120} autoComplete="off" spellCheck={false}
          placeholder={tr('Что вы хотите узнать?')} aria-label={tr('Поиск по ответам')}
          onChange={(e) => { onQuery(e.target.value); if (article) to(undefined, true) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && found?.ids[0]) to(found.ids[0], true) }} />
        {query && <button type="button" className="help-clear" aria-label={tr('Очистить поиск')} title={tr('Очистить поиск')}
          onClick={() => { onQuery(''); input.current?.focus() }}><Icon name="x" /></button>}
      </div>
      <span className="sr-only" role="status">{found ? tr`Найдено ответов: ${found.ids.length}` : ''}</span>

      {found ? (found.ids.length
        ? <><h2>{tr`Найдено ответов: ${found.ids.length}`}</h2>{list(found.ids as AnswerId[], found.stems)}</>
        : <div className="help-none">
          <b>{tr('Такого ответа нет')}</b>
          <p>{tr('Попробуйте одно или два слова, например «бюджет» или «пароль».')} {tr('Больше подробностей — здесь:')} {wiki}</p>
          <button type="button" className="btn" onClick={() => { onQuery(''); to(undefined, true) }}>{tr('Показать все темы')}</button>
        </div>)
        : topic ? <>
          <div className="help-crumb"><button type="button" className="btn-link" onClick={() => to()}><Icon name="back" />{tr('Все темы')}</button></div>
          <h2>{topic.title}</h2>
          {list(topic.items, [])}
        </>
          : <>
            <div className="help-topics">
              {TOPICS.map((t) => (
                <button key={t.id} type="button" className="help-topic" onClick={() => to(t.id)}>
                  <Icon name={t.icon} />
                  <span><b>{t.title}</b><span className="muted small">{t.items.length} {plural(t.items.length, 'ответ', 'ответа', 'ответов')}</span></span>
                </button>
              ))}
            </div>
            <h2>{tr('Чаще всего спрашивают')}</h2>
            {list(OFTEN, [])}
          </>}
    </div>
  )
}

function Marked({ text, stems }: { text: string; stems: string[] }) {
  return <>{keyed(marks(text, stems), (m) => m.text).map(({ key, item }) => (item.hit ? <mark key={key}>{item.text}</mark> : item.text))}</>
}

// ---------- Ответ ----------
function Body({ id, user, stems, go, onJump, onArticle }: {
  id: AnswerId; user: User; stems: string[]; go: (r: Route) => void; onJump: (from: AnswerId) => void; onArticle: (id: AnswerId) => void
}) {
  // Почему часть ссылок не открыть: по одному разу на причину, под ответом.
  const why = new Set<string>()
  const link = (to: string, label: string, key: string): ReactNode => {
    const text = <Marked text={label} stems={stems} />
    const ext = to.startsWith('wiki:') ? `${WIKI}/${encodeURIComponent(to.slice(5))}` : to === 'issues' ? `${SOURCE_LINK}/issues` : to === 'source' ? SOURCE_LINK : ''
    if (ext) return <a key={key} className="help-link" href={ext} target="_blank" rel="noreferrer">{text}<Icon name="external" /></a>
    let run: () => void
    if (to.startsWith('?')) run = () => onArticle(to.slice(1) as AnswerId)
    else if (to.startsWith('page:')) run = () => { const route = PAGES[to.slice(5)]; if (route) go(route) }
    else {
      const target = TARGETS[to]
      if (!target) return <b key={key}>{text}</b>
      const need = missing(user, target.section, target.needs)
      if (need) { why.add(WHY[need]); return <b key={key}>{text}</b> }
      run = () => { onJump(id); go({ page: 'settings', section: target.section, focus: to }) }
    }
    return <button key={key} type="button" className="help-link" onClick={run}>{text}</button>
  }
  const inline = (s: string) => keyed(s.split(/(\*\*[^*]+\*\*|\[\[[^[\]]+\]\])/).filter(Boolean), String).map(({ key, item: part }) => {
    if (part.startsWith('**')) return <b key={key}><Marked text={part.slice(2, -2)} stems={stems} /></b>
    const match = /^\[\[([^[\]|]+)\|([^[\]|]+)\]\]$/.exec(part)
    return match?.[1] && match[2] ? link(match[1], match[2], key) : <Marked key={key} text={part} stems={stems} />
  })
  // Подряд идущие шаги и пункты — один список.
  const out: { tag: 'p' | 'ol' | 'ul'; rows: string[] }[] = []
  for (const l of lines(id)) {
    const tag = /^\d+\. /.test(l) ? 'ol' : l.startsWith('- ') ? 'ul' : 'p'
    const last = out[out.length - 1]
    const row = tag === 'p' ? l : l.replace(/^(?:-|\d+\.) /, '')
    if (tag !== 'p' && last?.tag === tag) last.rows.push(row)
    else out.push({ tag, rows: [row] })
  }
  const body = keyed(out, (x) => x.rows.join('\n')).map(({ key, item: { tag: Tag, rows } }) => (Tag === 'p'
    ? <p key={key} className={/^\*\*[^*]+\*\*$/.test(rows[0] ?? '') ? 'help-sub' : undefined}>{inline(rows[0] ?? '')}</p>
    : <Tag key={key}>{keyed(rows, String).map((row) => <li key={row.key}>{inline(row.item)}</li>)}</Tag>))
  return <div className="help-a">{body}{[...why].map((w) => <p key={w} className="help-why"><Icon name="lock" />{w}</p>)}</div>
}

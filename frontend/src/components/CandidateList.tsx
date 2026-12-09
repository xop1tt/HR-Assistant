import { useState } from 'react'
import { applyFilters, GROUPS, groupOf, isFiltered, type Filters, type Group } from '../listing'
import { MAX_COMPARE } from '../router'
import type { Candidate } from '../types'
import { REC, ScoreBar } from '../ui'

// Список кандидатов слева: группы «Сильные / Под вопросом / Не проходят», общие фильтры,
// отметки для сравнения рядом (2–5 кандидатов).
export function CandidateList({ candidates, filters, current, selected, onToggle, onOpen }: {
  candidates: Candidate[]; filters: Filters; current: string | null
  selected: string[]; onToggle: (id: string) => void; onOpen: (id: string) => void
}) {
  const [closed, setClosed] = useState<Set<Group>>(new Set())
  const list = applyFilters(candidates, filters)
  if (!candidates.length) return <p className="muted pad-s">Резюме ещё не загружены.</p>
  if (!list.length) return <p className="muted pad-s">Никто не подходит под фильтр.</p>
  const full = selected.length >= MAX_COMPARE
  const flip = (g: Group) => setClosed((s) => { const n = new Set(s); if (n.has(g)) n.delete(g); else n.add(g); return n })

  return (
    <>
      {isFiltered(filters) && <p className="muted small pad-s" style={{ paddingBottom: 0 }}>Показано {list.length} из {candidates.length}</p>}
      {GROUPS.map(({ id, label }) => {
        const items = list.filter((c) => groupOf(c) === id)
        if (!items.length) return null
        const open = !closed.has(id)
        return (
          <section key={id} className="cgroup">
            <button className="group-title" aria-expanded={open} onClick={() => flip(id)}>
              <span className={`gdot g-${id}`} aria-hidden="true" />{label} · {items.length}
              <span className="chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
            </button>
            {open && <ul className="list">
              {items.map((c) => {
                const checked = selected.includes(c.id)
                return (
                  <li key={c.id} className="citem">
                    <input type="checkbox" className="pick" checked={checked} disabled={!checked && full}
                      aria-label={`Сравнить: ${c.display_name}`} title={!checked && full ? `Можно сравнить до ${MAX_COMPARE} кандидатов` : 'Отметить для сравнения'}
                      onChange={() => onToggle(c.id)} />
                    <button className={c.id === current ? 'item on' : 'item'} aria-current={c.id === current} onClick={() => onOpen(c.id)}>
                      <span className="row between" style={{ flexWrap: 'nowrap' }}>
                        <span className="b">{c.display_name}</span>
                        <span className="b">{c.score !== null ? c.score : ''}</span>
                      </span>
                      {c.score !== null && <ScoreBar score={c.score} />}
                      <span className="small">
                        {c.status === 'done' && c.recommendation && <span className={REC[c.recommendation].cls + '-fg'}>{REC[c.recommendation].label}</span>}
                        {(c.status === 'uploaded' || c.status === 'processing') && <span className="muted">анализ…</span>}
                        {c.status === 'error' && <span className="tag-bad-fg">ошибка анализа</span>}
                        {c.decision && <span className="muted"> · решение принято</span>}
                        {c.stale && <span className="tag-mid-fg"> · устарел</span>}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>}
          </section>
        )
      })}
    </>
  )
}

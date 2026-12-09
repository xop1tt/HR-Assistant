import { useState } from 'react'
import { api } from '../api'
import type { Kind, RequirementIn, Vacancy } from '../types'
import { KIND_LABEL } from '../ui'

export function RequirementsEditor({ vacancy, onClose, onSaved }: { vacancy: Vacancy; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(vacancy.title)
  const [reqs, setReqs] = useState<RequirementIn[]>(vacancy.requirements.map(({ text, kind, weight }) => ({ text, kind, weight: weight ?? 1 })))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const update = (i: number, patch: Partial<RequirementIn>) => setReqs(reqs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const clean = reqs.filter((r) => r.text.trim())

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await api.updateVacancy(vacancy.id, { title: title.trim(), requirements: clean })
      onSaved()
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="req-title">
      <div className="wizard-card">
        <header className="wizard-head">
          <h1 id="req-title">Вакансия и требования</h1>
          <button className="btn-link" onClick={onClose}>Отмена</button>
        </header>
        <div className="wizard-body stack">
          <label className="field">Название
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <p className="muted small">Если изменить текст или тип требования, уже проанализированные резюме будут отмечены как устаревшие: их можно пересчитать одной кнопкой. Важность меняет только балл, он пересчитывается сразу и без обращения к модели.</p>
          {reqs.map((r, i) => (
            <div key={i} className="req-edit">
              <input aria-label={`Требование ${i + 1}`} value={r.text} onChange={(e) => update(i, { text: e.target.value })} />
              <select aria-label="Тип требования" value={r.kind} onChange={(e) => update(i, { kind: e.target.value as Kind })}>
                <option value="must">{KIND_LABEL.must}</option>
                <option value="nice">{KIND_LABEL.nice}</option>
              </select>
              <select aria-label="Важность требования" value={r.weight ?? 1} onChange={(e) => update(i, { weight: Number(e.target.value) })}>
                <option value={1}>обычное</option>
                <option value={2}>важное ×2</option>
                <option value={3}>ключевое ×3</option>
              </select>
              <button className="btn-link" onClick={() => setReqs(reqs.filter((_, j) => j !== i))}>Удалить</button>
            </div>
          ))}
          <div><button className="btn" onClick={() => setReqs([...reqs, { text: '', kind: 'must', weight: 1 }])}>Добавить требование</button></div>
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
        <footer className="wizard-foot">
          <span className="grow" />
          <button className="btn primary" disabled={busy || !clean.length || !title.trim()} onClick={save}>Сохранить</button>
        </footer>
      </div>
    </div>
  )
}

import { tr } from '../i18n'
import { HELP } from '../help'
import { Info } from './Info'
import { useState } from 'react'
import { api } from '../api'
import type { Vacancy } from '../types'
import { fromRequirements, RequirementFields, toRequirements } from './RequirementFields'

export function RequirementsEditor({ vacancy, onClose, onSaved }: { vacancy: Vacancy; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(vacancy.title)
  const [draft, setDraft] = useState(() => fromRequirements(vacancy.requirements.map(({ text, kind, weight }) => ({ text, kind, weight: weight ?? 1 }))))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const clean = toRequirements(draft)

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
      <div className="wizard-card wide">
        <header className="wizard-head">
          <h1 id="req-title">{tr('Вакансия и требования')}<Info about={tr('Что будет после изменения требований')} text={HELP.reqEdit} /></h1>
          <button className="btn-link" onClick={onClose}>{tr('Отмена')}</button>
        </header>
        <div className="wizard-body stack">
          <label className="field">{tr('Название')}
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <RequirementFields value={draft} onChange={setDraft} weights />
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
        <footer className="wizard-foot">
          <span className="grow" />
          <button className="btn primary" disabled={busy || !clean.length || !title.trim()} onClick={save}>{tr('Сохранить')}</button>
        </footer>
      </div>
    </div>
  )
}

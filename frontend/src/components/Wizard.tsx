import { useState } from 'react'
import { api } from '../api'
import { FileDrop } from './FileDrop'
import { emptyDraft, fromRequirements, RequirementFields, toRequirements } from './RequirementFields'
import { useToast } from './Overlay'

const STEPS = ['Вакансия', 'Требования', 'Резюме', 'Запуск']

export function Wizard({ onDone, onCancel }: { onDone: (vacancyId: string) => void; onCancel: () => void }) {
  const [step, setStep] = useState(0)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [draft, setDraft] = useState(emptyDraft)
  const [extractedFor, setExtractedFor] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toast = useToast()

  const goRequirements = async () => {
    setError('')
    if (description.trim() && description !== extractedFor) {
      setBusy(true)
      try {
        const r = await api.extract(description)
        // Найденное ИИ ложится поверх уже заполненных полей: свои требования заменяются, основные сохраняются,
        // если ИИ не нашёл того же самого.
        const found = fromRequirements(r.requirements)
        setDraft((d) => ({
          experience: found.experience.years ? found.experience : d.experience,
          education: found.education.level ? found.education : d.education,
          languages: found.languages.length ? found.languages : d.languages,
          custom: found.custom,
        }))
        setExtractedFor(description)
      } catch (e) {
        setError(`Не удалось выделить требования: ${(e as Error).message}. Добавьте их вручную.`)
      } finally { setBusy(false) }
    }
    setStep(1)
  }

  const cleanReqs = toRequirements(draft)
  // Без требований вакансию можно создать, но анализ резюме не запустится: файлы загружаются позже.
  const noReqs = cleanReqs.length === 0

  const finish = async () => {
    setBusy(true)
    setError('')
    try {
      const v = await api.createVacancy({ title: title.trim(), description, requirements: cleanReqs })
      if (files.length && !noReqs) {
        const up = await api.upload(v.id, files)
        if (up.errors.length) toast(<>Вакансия создана, но не все файлы загружены:<br />{up.errors.map((e) => `${e.file_name}: ${e.error}`).join('; ')}</>, 'error')
      }
      onDone(v.id)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="wizard">
      <div className="wizard-card" role="dialog" aria-modal="true" aria-label="Новая вакансия">
        <header className="wizard-head">
          <h1>Новая вакансия</h1>
          <button className="btn-link" onClick={onCancel}>Отмена</button>
        </header>
        <ol className="steps" aria-label="Шаги">
          {STEPS.map((s, i) => (
            <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
              <span className="num">{i + 1}</span>{s}
            </li>
          ))}
        </ol>

        <div className="wizard-body">
          {step === 0 && <div className="stack">
            <label className="field">Название вакансии
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Например, Python-разработчик (backend)" autoFocus />
            </label>
            <label className="field">Текст вакансии
              <textarea rows={14} value={description} onChange={(e) => setDescription(e.target.value)}
                placeholder="Вставьте описание целиком: ИИ выделит требования, а вы их проверите на следующем шаге." />
            </label>
          </div>}

          {step === 1 && <div className="stack">
            <p className="muted">Проверьте требования. По ним ИИ оценит каждое резюме. Обязательные весят вдвое больше желательных.
              Шаг можно пропустить и добавить требования позже. Не добавляйте требований к полу, возрасту, внешности, семейному положению или гражданству.</p>
            <RequirementFields value={draft} onChange={setDraft} />
          </div>}

          {step === 2 && <div className="stack">
            <p className="muted">Можно загрузить сразу или позже на рабочем месте. Перед отправкой модели контакты и личные данные удаляются из текста.</p>
            {noReqs
              ? <p className="contr">Требования не заданы, поэтому резюме пока не с чем сравнивать. Создайте вакансию, добавьте требования
                  в «Обзор и требования», а затем загрузите резюме.</p>
              : <FileDrop files={files} onChange={setFiles} />}
          </div>}

          {step === 3 && <div className="stack">
            <dl className="review">
              <dt>Вакансия</dt><dd>{title}</dd>
              <dt>Требования</dt><dd>{noReqs ? 'не заданы, добавите позже' : `${cleanReqs.filter((r) => r.kind === 'must').length} обязательных, ${cleanReqs.filter((r) => r.kind === 'nice').length} желательных`}</dd>
              <dt>Резюме</dt><dd>{files.length && !noReqs ? `${files.length} файл(ов), анализ начнётся сразу` : 'пока нет'}</dd>
            </dl>
          </div>}
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>

        <footer className="wizard-foot">
          {step > 0 && <button className="btn" disabled={busy} onClick={() => setStep(step - 1)}>Назад</button>}
          <span className="grow" />
          {step === 0 && <button className="btn primary" disabled={busy || !title.trim()} title={!title.trim() ? 'Сначала укажите название вакансии' : undefined} onClick={goRequirements}>{busy ? 'Выделяем требования…' : 'Далее'}</button>}
          {step === 1 && <button className="btn primary" onClick={() => setStep(2)}>Далее</button>}
          {step === 2 && <button className="btn primary" onClick={() => setStep(3)}>Далее</button>}
          {step === 3 && <button className="btn primary" disabled={busy} onClick={finish}>{busy ? 'Создаём…' : files.length && !noReqs ? 'Создать и запустить анализ' : 'Создать вакансию'}</button>}
        </footer>
      </div>
    </div>
  )
}

import { tr } from '../i18n'
import { useRef, useState } from 'react'

export function FileDrop({ files, onChange }: { files: File[]; onChange: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const add = (list: FileList | null) => {
    if (!list) return
    const names = new Set(files.map((f) => f.name))
    onChange([...files, ...Array.from(list).filter((f) => !names.has(f.name))])
  }
  return (
    <div className="stack-s">
      <div
        className={over ? 'drop over' : 'drop'}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files) }}
      >
        <p className="b">{tr('Перетащите файлы резюме сюда')}</p>
        <p className="muted small">{tr('PDF, DOCX, DOC, RTF, ODT или TXT, до 10 МБ каждый')}</p>
        <button type="button" className="btn" onClick={() => input.current?.click()}>{tr('Выбрать файлы')}</button>
        <input ref={input} type="file" multiple accept=".pdf,.docx,.doc,.rtf,.odt,.txt" hidden onChange={(e) => { add(e.target.files); e.target.value = '' }} />
      </div>
      {files.length > 0 && (
        <ul className="file-list">
          {files.map((f) => (
            <li key={f.name}>
              <span>{f.name}</span>
              <button type="button" className="btn-link" aria-label={tr`Убрать ${f.name}`} onClick={() => onChange(files.filter((x) => x !== f))}>{tr('Убрать')}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

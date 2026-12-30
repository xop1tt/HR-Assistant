import { useId, type ReactNode } from 'react'
import { Info } from './Info'

// Строительные блоки страниц настроек в стиле Customers: группа с заголовком и строки
// «название и пояснение слева — элемент управления справа», разделённые тонкой линией.

export function SetGroup({ title, note, info, anchor, children }: { title: string; note?: ReactNode; info?: string; anchor?: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="sgroup" data-set={anchor} aria-labelledby={id}>
      <h2 id={id} className="sgroup-title">{title}{info && <Info about={title} text={info} />}</h2>
      <div className="sgroup-body">{children}</div>
      {note && <p className="sgroup-note">{note}</p>}
    </section>
  )
}

/** Строка настройки. hint — коротко, что произойдёт; info — подробности под значком «i» (help.ts). stack — элемент управления под текстом (широкие наборы кнопок, плитки, формы). anchor — имя для ссылок из «Помощи» (helpTargets.ts). */
export function SetRow({ title, hint, info, children, stack, labelFor, anchor }: {
  title: string; hint?: ReactNode; info?: string; children?: ReactNode; stack?: boolean; labelFor?: string; anchor?: string
}) {
  return (
    <div className={stack ? 'srow stack' : 'srow'} data-set={anchor}>
      <div className="srow-text">
        <div className="srow-title">{labelFor ? <label htmlFor={labelFor}>{title}</label> : title}{info && <Info about={title} text={info} />}</div>
        {hint && <div className="srow-hint">{hint}</div>}
      </div>
      {children !== undefined && <div className="srow-ctl">{children}</div>}
    </div>
  )
}

/** Вариант выбора карточкой. Название варианта — имя кнопки, пояснение экранный диктор читает отдельно. */
export function RadioCard({ name, title, hint, tip, checked, disabled, onSelect }: {
  name: string; title: string; hint: string; tip?: string; checked: boolean; disabled?: boolean; onSelect: () => void
}) {
  const id = useId()
  return (
    <label className={checked ? 'mode-opt on' : 'mode-opt'} title={tip}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onSelect}
        aria-labelledby={id} aria-describedby={`${id}-hint`} />
      <span><b id={id}>{title}</b><span className="muted small" id={`${id}-hint`}>{hint}</span></span>
    </label>
  )
}

/** Переключатель «вкл/выкл» (role="switch"): то же значение, что и флажок, но в виде тумблера. */
export function Toggle({ checked, onChange, label, disabled, title }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; title?: string
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={title} disabled={disabled}
      className={checked ? 'toggle on' : 'toggle'} onClick={() => onChange(!checked)}>
      <span className="toggle-knob" aria-hidden="true" />
    </button>
  )
}

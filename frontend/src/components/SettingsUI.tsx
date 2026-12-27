import { useId, type ReactNode } from 'react'

// Строительные блоки страниц настроек в стиле Customers: группа с заголовком и строки
// «название и пояснение слева — элемент управления справа», разделённые тонкой линией.

export function SetGroup({ title, note, children }: { title: ReactNode; note?: ReactNode; children: ReactNode }) {
  const id = useId()
  return (
    <section className="sgroup" aria-labelledby={id}>
      <h2 id={id} className="sgroup-title">{title}</h2>
      <div className="sgroup-body">{children}</div>
      {note && <p className="sgroup-note">{note}</p>}
    </section>
  )
}

/** Строка настройки. stack — элемент управления под текстом (широкие наборы кнопок, плитки, формы). */
export function SetRow({ title, hint, children, stack, labelFor }: {
  title: ReactNode; hint?: ReactNode; children?: ReactNode; stack?: boolean; labelFor?: string
}) {
  return (
    <div className={stack ? 'srow stack' : 'srow'}>
      <div className="srow-text">
        {labelFor ? <label className="srow-title" htmlFor={labelFor}>{title}</label> : <div className="srow-title">{title}</div>}
        {hint && <div className="srow-hint">{hint}</div>}
      </div>
      {children !== undefined && <div className="srow-ctl">{children}</div>}
    </div>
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

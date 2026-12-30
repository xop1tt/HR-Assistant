import type { AITemplate } from '../types'
import type { ReactNode } from 'react'

/** Кто выдал ключ GigaChat (физлицо, ИП, компания). codes — показывать и сам код, как в кабинете провайдера. */
export function ScopePick({ scope, value, codes = false, onChange, children }: {
  scope: NonNullable<AITemplate['options']['scope']>; value: string | undefined; codes?: boolean; onChange: (v: string) => void; children?: ReactNode
}) {
  return (
    <fieldset className="field">
      <legend>{scope.label}</legend>
      <div className="seg-pick" role="radiogroup" aria-label={scope.label}>
        {scope.choices.map((c) => (
          <button type="button" key={c.value} role="radio" aria-checked={value === c.value}
            className={value === c.value ? 'on' : ''} onClick={() => onChange(c.value)}>
            <span className="b">{c.label}</span>{codes && <span className="small muted mono">{c.value}</span>}
          </button>
        ))}
      </div>
      {children}
    </fieldset>
  )
}


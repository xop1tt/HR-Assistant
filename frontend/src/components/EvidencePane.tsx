import type { CandidateDetail } from '../types'
import { Icon } from './Icon'

const PII_LABEL: Record<string, string> = {
  name: 'ФИО', email: 'email', url: 'ссылки', contact: 'контакты', phone: 'телефон',
  birth_date: 'дата рождения', personal: 'личные данные', age: 'возраст',
}

// Панель доказательств: обезличенный текст резюме, который видела модель.
// На следующем этапе сюда добавится подсветка цитат по сноскам из отчёта.
export function EvidencePane({ cand, onClose }: { cand: CandidateDetail; onClose: () => void }) {
  const removed = Object.entries(cand.removed_personal_data ?? {}).filter(([, n]) => n > 0)
  return (
    <aside className="evidence" aria-label="Резюме">
      <div className="evidence-head">
        <span className="b">Резюме · обезличенный текст</span>
        <button className="icon-btn" aria-label="Скрыть панель резюме" onClick={onClose}><Icon name="panel" /></button>
      </div>
      <div className="scroll stack-s">
        <div className="small muted row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Icon name="lock" />Этот текст получила модель. Исходный файл хранится на сервере компании.</div>
        {removed.length > 0 && <div className="pii">{removed.map(([k, n]) => <span key={k}>{PII_LABEL[k] ?? k}: {n}</span>)}</div>}
        {cand.anonymized_text
          ? <div className="cv-text">{cand.anonymized_text}</div>
          : <p className="muted">{cand.status === 'error' ? 'Текст не извлечён.' : 'Текст ещё не готов.'}</p>}
      </div>
    </aside>
  )
}

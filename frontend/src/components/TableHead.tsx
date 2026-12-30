import type { ReactNode } from 'react'
import { tr } from '../i18n'

/** Строка заголовков таблицы: внутри только <th>. */
export function TableHead({ children }: { children: ReactNode }) {
  return <thead><tr>{children}</tr></thead>
}

/** Заголовок столбца с меню строки: виден только экранному диктору. */
export function ActionsHead() {
  return <th className="act"><span className="sr-only">{tr('Действия')}</span></th>
}

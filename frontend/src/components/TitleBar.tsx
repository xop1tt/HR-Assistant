import { tr } from '../i18n'
import type { ReactNode } from 'react'
import { desktopCommand, hasOwnTitleBar, useDesktop } from '../desktop'
import { Icon } from './Icon'

// Заголовок окна, как в Customers: слева кнопка левой панели, по центру поиск,
// справа уведомления (end) и кнопки окна.
// В настольной программе системной рамки нет: окно тянут за пустое место заголовка (app-region в styles.css).
// В обычном браузере (сервер компании) заголовок тот же, но без кнопок окна.
export function TitleBar({ rail, end, children }: {
  rail?: { hidden: boolean; toggle: () => void }; end?: ReactNode; children?: ReactNode
}) {
  const label = rail?.hidden ? tr('Развернуть левое меню') : tr('Свернуть левое меню')
  return (
    <div className="titlebar no-print">
      <div className="tb-side">
        {rail && <button className="icon-btn" aria-label={label} title={label} aria-pressed={!rail.hidden} onClick={rail.toggle}><Icon name="sidebar" /></button>}
      </div>
      <div className="tb-center">{children}</div>
      <div className="tb-side end">{end}{hasOwnTitleBar() && <WinControls />}</div>
    </div>
  )
}

const WIN = {
  min: 'M0 5h10', max: 'M.5.5h9v9h-9z', restore: 'M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z', close: 'M0 0l10 10M10 0L0 10',
}
const Glyph = ({ d }: { d: string }) => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" /></svg>

function WinControls() {
  const max = Boolean(useDesktop()?.maximized)
  return (
    <div className="win-controls">
      <button aria-label={tr('Свернуть окно')} title={tr('Свернуть окно')} onClick={() => desktopCommand('win', { op: 'minimize' })}><Glyph d={WIN.min} /></button>
      <button aria-label={max ? tr('Восстановить размер окна') : tr('Развернуть окно')} title={max ? tr('Восстановить размер окна') : tr('Развернуть окно')}
        onClick={() => desktopCommand('win', { op: 'maximize' })}><Glyph d={max ? WIN.restore : WIN.max} /></button>
      <button className="close" aria-label={tr('Закрыть окно')} title={tr('Закрыть окно')} onClick={() => desktopCommand('win', { op: 'close' })}><Glyph d={WIN.close} /></button>
    </div>
  )
}

/** Окно целиком: заголовок и содержимое под ним. bar не задан — заголовок нужен только программе (вход, загрузка). */
export function AppFrame({ bar, children }: { bar?: ReactNode; children: ReactNode }) {
  return (
    <div className="app-frame">
      {bar ?? (hasOwnTitleBar() && <TitleBar />)}
      <div className="app-body">{children}</div>
    </div>
  )
}

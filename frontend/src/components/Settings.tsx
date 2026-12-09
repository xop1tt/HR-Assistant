import type { User } from '../types'
import type { Route } from '../router'
import { Icon, type IconName } from './Icon'
import { isDesktop, openDesktopSettings } from '../desktop'

// Общая точка входа в настройки: программа (обновления, подключение к серверу), ИИ, сотрудники.
export function SettingsPage({ user, go, onChangePassword, onClose }: {
  user: User; go: (r: Route) => void; onChangePassword: () => void; onClose: () => void
}) {
  const admin = user.role === 'admin'
  const item = (icon: IconName, title: string, text: string, onClick: () => void) => (
    <button className="settings-item" onClick={onClick}>
      <Icon name={icon} />
      <span><span className="b">{title}</span><br /><span className="muted small">{text}</span></span>
    </button>
  )
  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="wizard-card">
        <header className="wizard-head">
          <h1 id="settings-title">Настройки</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        <div className="wizard-body stack">
          <p className="muted">
            {user.local_mode
              ? 'Программа работает на этом компьютере: данные хранятся только здесь, сервер не нужен.'
              : `Сервер организации «${user.organization_name}».`}
          </p>
          <div className="settings-list">
            {isDesktop() && item('gear', 'Программа', 'Обновления, канал stable или beta, подключение к серверу компании', openDesktopSettings)}
            {admin && item('chip', 'ИИ и расходы', 'Провайдеры и ключи, модели, бюджет и лимиты', () => go({ page: 'ai' }))}
            {admin && !user.local_mode && item('org', 'Пользователи', 'Рекрутеры и владельцы, временные пароли', () => go({ page: 'users' }))}
            {item('chart', 'Отчёты и данные', 'Аналитика, журнал действий, срок хранения резюме', () => go({ page: 'reports' }))}
            {!user.local_mode && item('lock', 'Пароль', 'Сменить пароль входа', onChangePassword)}
          </div>
          {!isDesktop() && user.local_mode && <p className="muted small">Настройки программы открываются в окне программы.</p>}
        </div>
      </div>
    </div>
  )
}

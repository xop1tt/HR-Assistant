import { useEffect, useState } from 'react'
import { api } from '../api'
import type { User } from '../types'

const ROLE = { admin: 'Администратор', recruiter: 'Рекрутер' } as const

function tempPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return 'Hr-' + Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14)
}

export function Users({ me, onClose }: { me: User; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([])
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<'admin' | 'recruiter'>('recruiter')
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null)
  const [error, setError] = useState('')

  const load = () => api.users().then(setUsers).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const password = tempPassword()
    try {
      await api.createUser({ email, name, role, temporary_password: password })
      setCreated({ email, password })
      setEmail(''); setName(''); setRole('recruiter')
      load()
    } catch (err) { setError((err as Error).message) }
  }

  const update = async (u: User, patch: Partial<{ role: 'admin' | 'recruiter'; is_active: boolean }>) => {
    setError('')
    try { await api.updateUser(u.id, patch); load() } catch (err) { setError((err as Error).message) }
  }

  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="users-title">
      <div className="wizard-card">
        <header className="wizard-head">
          <h1 id="users-title">Пользователи · {me.organization_name}</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        <div className="wizard-body stack">
          <table className="users">
            <thead><tr><th>Пользователь</th><th>Роль</th><th>Статус</th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td><div className="b">{u.name || u.email}</div><div className="muted small">{u.email}</div></td>
                  <td>
                    <select aria-label={`Роль ${u.email}`} value={u.role} disabled={u.id === me.id}
                      onChange={(e) => update(u, { role: e.target.value as 'admin' | 'recruiter' })}>
                      <option value="recruiter">{ROLE.recruiter}</option>
                      <option value="admin">{ROLE.admin}</option>
                    </select>
                  </td>
                  <td>
                    {u.id === me.id ? <span className="muted">это вы</span> : (
                      <button className="btn-link" onClick={() => update(u, { is_active: !u.is_active })}>
                        {u.is_active ? 'Отключить' : 'Включить'}
                      </button>
                    )}
                    {u.must_change_password && u.is_active && <div className="muted small">ещё не сменил временный пароль</div>}
                    {!u.is_active && <div className="small tag-bad-fg">отключён</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <form className="stack-s" onSubmit={add}>
            <h2>Добавить пользователя</h2>
            <div className="req-edit">
              <input type="email" required aria-label="Email" placeholder="email@company.ru" value={email} onChange={(e) => setEmail(e.target.value)} />
              <select aria-label="Роль" value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'recruiter')}>
                <option value="recruiter">{ROLE.recruiter}</option>
                <option value="admin">{ROLE.admin}</option>
              </select>
              <button className="btn primary">Добавить</button>
            </div>
            <input aria-label="Имя" placeholder="Имя (необязательно)" value={name} onChange={(e) => setName(e.target.value)} />
          </form>
          {created && (
            <div className="ok-box" role="status">
              Пользователь {created.email} создан. Временный пароль: <code className="b">{created.password}</code>.
              Передайте его лично; при первом входе система попросит сменить пароль. Больше этот пароль не будет показан.
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  )
}

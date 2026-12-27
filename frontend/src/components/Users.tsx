import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Invite, User } from '../types'
import { Sheet, useConfirm } from './Overlay'
import { plural } from '../ui'
import { useUnsaved } from './Unsaved'

type Role = 'admin' | 'recruiter'
const ROLE = { admin: 'Владелец', recruiter: 'Рекрутер' } as const

function tempPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return 'Hr-' + Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14)
}

export function Users({ me, onClose }: { me: User; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([])
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('recruiter')
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null)
  const [error, setError] = useState('')

  const [invites, setInvites] = useState<Invite[]>([])
  const [invRole, setInvRole] = useState<Role>('recruiter')
  const [invEmail, setInvEmail] = useState('')
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const load = () => {
    api.users().then(setUsers).catch((e) => setError(e.message))
    api.invites().then(setInvites).catch(() => setInvites([]))
  }
  const invite = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(''); setCopied(false)
    try {
      const inv = await api.createInvite({ role: invRole, email: invEmail.trim() || undefined })
      setLink(`${location.origin}${location.pathname}#/invite/${inv.token}`)
      setInvEmail('')
      load()
    } catch (err) { setError((err as Error).message) }
  }
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true) } catch { /* буфер недоступен */ } }
  const revoke = async (i: Invite) => {
    setError('')
    try { await api.revokeInvite(i.id); load() } catch (err) { setError((err as Error).message) }
  }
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

  const ask = useConfirm()
  const [roles, setRoles] = useState<Record<string, Role>>({})
  const dropRole = (id: string) => setRoles(({ [id]: _, ...rest }) => rest)
  const pickRole = (u: User, r: Role) => { if (r === u.role) dropRole(u.id); else setRoles((x) => ({ ...x, [u.id]: r })) }
  const endSessions = async (u: User) => {
    if (!await ask({ title: `Завершить сеансы ${u.name || u.email}?`, ok: 'Завершить', danger: true,
      text: 'Сотрудник выйдет на всех устройствах и должен будет войти снова. Пароль не меняется: если его могли узнать, отключите пользователя.' })) return
    setError('')
    try { await api.endSessions(u.id); load() } catch (err) { setError((err as Error).message) }
  }

  const approve = async (u: User) => {
    setError('')
    try {
      // Роль, выбранную в заявке, но ещё не сохранённую, применяем вместе с одобрением.
      if (roles[u.id]) { await api.updateUser(u.id, { role: roles[u.id] }); dropRole(u.id) }
      await api.approveSignup(u.id); load()
    } catch (err) { setError((err as Error).message) }
  }
  const reject = async (u: User) => {
    if (!await ask({ title: `Отклонить заявку ${u.email}?`, ok: 'Отклонить', danger: true,
      text: 'Заявка и учётная запись удалятся. Человек сможет подать заявку снова, если регистрация останется включённой.' })) return
    setError('')
    try { await api.rejectSignup(u.id); dropRole(u.id); load() } catch (err) { setError((err as Error).message) }
  }
  // Роли меняются черновиком и применяются плашкой «Сохранить»; остальные кнопки действуют сразу.
  useUnsaved(Object.keys(roles).length > 0, async () => {
    try {
      for (const [id, r] of Object.entries(roles)) { await api.updateUser(id, { role: r }); dropRole(id) }
    } finally { setUsers(await api.users()) }
  }, () => setRoles({}))
  const requests = users.filter((u) => u.signup_pending)
  const members = users.filter((u) => !u.signup_pending)

  const update = async (u: User, patch: { is_active: boolean }) => {
    setError('')
    try { await api.updateUser(u.id, patch); load() } catch (err) { setError((err as Error).message) }
  }

  return (
    <Sheet title={`Пользователи · ${me.organization_name}`} onClose={onClose}>
          {requests.length > 0 && <section className="stack-s" aria-label="Заявки на доступ">
            <h2>Заявки на доступ · {requests.length}</h2>
            <table className="users">
              <tbody>{requests.map((u) => (
                <tr key={u.id}>
                  <td><div className="b">{u.name || u.email}</div><div className="muted small">{u.email} · зарегистрировался сам</div></td>
                  <td>
                    <select aria-label={`Роль ${u.email}`} value={roles[u.id] ?? u.role} onChange={(e) => pickRole(u, e.target.value as Role)}>
                      <option value="recruiter">{ROLE.recruiter}</option>
                      <option value="admin">{ROLE.admin}</option>
                    </select>
                  </td>
                  <td><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <button className="btn sm primary" onClick={() => approve(u)}>Одобрить</button>
                    <button className="btn sm" onClick={() => reject(u)}>Отклонить</button>
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </section>}
          <table className="users">
            <thead><tr><th>Пользователь</th><th>Роль</th><th>Статус</th></tr></thead>
            <tbody>
              {members.map((u) => (
                <tr key={u.id}>
                  <td><div className="b">{u.name || u.email}</div><div className="muted small">{u.email}</div></td>
                  <td>
                    <select aria-label={`Роль ${u.email}`} value={roles[u.id] ?? u.role} disabled={u.id === me.id}
                      onChange={(e) => pickRole(u, e.target.value as Role)}>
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
                    {u.must_change_password && u.is_active && <div className="muted small">{u.password_expired ? 'истёк срок пароля' : 'ещё не сменил временный пароль'}</div>}
                    {u.id !== me.id && !!u.active_sessions && <div className="small">
                      <span className="muted">{u.active_sessions} {plural(u.active_sessions, 'сеанс', 'сеанса', 'сеансов')} · </span>
                      <button className="btn-link" onClick={() => endSessions(u)}>Завершить</button>
                    </div>}
                    {!u.is_active && <div className="small tag-bad-fg">отключён</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <form className="stack-s" onSubmit={invite}>
            <h2>Пригласить по ссылке</h2>
            <p className="muted small" style={{ margin: 0 }}>Сотрудник откроет ссылку, сам задаст имя и пароль и сразу попадёт в вашу организацию. Ссылка одноразовая и действует 7 дней.</p>
            <div className="req-edit">
              <input type="email" aria-label="Email приглашённого" placeholder="email (необязательно)" title="Если указать email, ссылкой сможет воспользоваться только он" value={invEmail} onChange={(e) => setInvEmail(e.target.value)} />
              <select aria-label="Роль приглашённого" value={invRole} onChange={(e) => setInvRole(e.target.value as Role)}>
                <option value="recruiter">{ROLE.recruiter}</option>
                <option value="admin">{ROLE.admin}</option>
              </select>
              <button className="btn primary">Создать ссылку</button>
            </div>
          </form>
          {link && (
            <div className="ok-box stack-s" role="status">
              <div>Ссылка создана. Отправьте её сотруднику: больше она показана не будет.</div>
              <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                <input readOnly aria-label="Ссылка-приглашение" value={link} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1 }} />
                <button type="button" className="btn" onClick={copy}>{copied ? 'Скопировано' : 'Копировать'}</button>
              </div>
            </div>
          )}
          {invites.length > 0 && (
            <table className="users">
              <thead><tr><th>Действующие приглашения</th><th>Роль</th><th>До</th><th /></tr></thead>
              <tbody>{invites.map((i) => (
                <tr key={i.id}>
                  <td className="small">{i.email || <span className="muted">любой email</span>}</td>
                  <td className="small">{ROLE[i.role]}</td>
                  <td className="small">{new Date(i.expires_at).toLocaleDateString('ru-RU')}</td>
                  <td><button className="btn-link tag-bad-fg" onClick={() => revoke(i)}>Отозвать</button></td>
                </tr>
              ))}</tbody>
            </table>
          )}

          <form className="stack-s" onSubmit={add}>
            <h2>Добавить с временным паролем</h2>
            <div className="req-edit">
              <input type="email" required aria-label="Email" placeholder="email@company.ru" value={email} onChange={(e) => setEmail(e.target.value)} />
              <select aria-label="Роль" value={role} onChange={(e) => setRole(e.target.value as Role)}>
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
    </Sheet>
  )
}

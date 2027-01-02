import { LOCALE, tr } from '../i18n'
import { TableHead } from './TableHead'
import { HELP } from '../help'
import { Info } from './Info'
import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Invite, User } from '../types'
import { Sheet, useConfirm } from './Overlay'
import { AccessRequests, IssueLink } from './Recovery'
import { plural } from '../ui'
import { useUnsaved } from './Unsaved'

type Role = 'admin' | 'recruiter'
const ROLE = { admin: tr('Владелец'), recruiter: tr('Рекрутер') } as const

function tempPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return `Hr-${Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14)}`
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
  const dropRole = (id: string) => setRoles((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== id)))
  const pickRole = (u: User, r: Role) => { if (r === u.role) dropRole(u.id); else setRoles((x) => ({ ...x, [u.id]: r })) }
  const endSessions = async (u: User) => {
    if (!await ask({ title: tr`Завершить сеансы ${u.name || u.email}?`, ok: tr('Завершить'), danger: true,
      text: tr('Сотрудник выйдет на всех устройствах и должен будет войти снова. Пароль не меняется: если его могли узнать, отключите пользователя.') })) return
    setError('')
    try { await api.endSessions(u.id); load() } catch (err) { setError((err as Error).message) }
  }

  const resetTwoFactor = async (u: User) => {
    if (!await ask({ title: tr`Выключить двухфакторный вход у ${u.name || u.email}?`, ok: tr('Выключить'), danger: true,
      text: tr('Нужно, если сотрудник потерял и телефон, и резервные коды. Сначала убедитесь, что просит именно он: позвоните или подойдите лично. Он выйдет на всех устройствах и сможет войти по одному паролю, а потом включит защиту снова.') })) return
    setError('')
    try { await api.resetTwoFactor(u.id); load() } catch (err) { setError((err as Error).message) }
  }

  // Кому сейчас выдаём ссылку для нового пароля.
  const [helping, setHelping] = useState<User | null>(null)
  const declineAccess = async (u: User) => {
    if (!await ask({ title: tr`Отклонить просьбу ${u.email}?`, ok: tr('Отклонить'), danger: true,
      text: tr('Пароль и учётная запись не изменятся. Если просил не этот человек, так и нужно.') })) return
    setError('')
    try { await api.declineAccess(u.id); load() } catch (err) { setError((err as Error).message) }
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
    if (!await ask({ title: tr`Отклонить заявку ${u.email}?`, ok: tr('Отклонить'), danger: true,
      text: tr('Заявка и учётная запись удалятся. Человек сможет подать заявку снова, если регистрация останется включённой.') })) return
    setError('')
    try { await api.rejectSignup(u.id); dropRole(u.id); load() } catch (err) { setError((err as Error).message) }
  }
  // Роли меняются черновиком и применяются плашкой «Сохранить»; остальные кнопки действуют сразу.
  useUnsaved(Object.keys(roles).length > 0, async () => {
    try {
      for (const [id, r] of Object.entries(roles)) {
      // oxlint-disable-next-line no-await-in-loop -- по очереди: при ошибке уже сохранённые роли не повторяются
      await api.updateUser(id, { role: r }); dropRole(id)
    }
    } finally { setUsers(await api.users()) }
  }, () => setRoles({}))
  const requests = users.filter((u) => u.signup_pending)
  const members = users.filter((u) => !u.signup_pending)

  const update = async (u: User, patch: { is_active: boolean }) => {
    setError('')
    try { await api.updateUser(u.id, patch); load() } catch (err) { setError((err as Error).message) }
  }

  return (
    <Sheet title={tr`Пользователи · ${me.organization_name}`} onClose={onClose}>
          <AccessRequests users={members.filter((u) => u.access_requested_at)} onIssue={setHelping} onDecline={declineAccess} />
          {helping && <IssueLink key={helping.id} user={helping} onIssued={load} onClose={() => setHelping(null)} />}
          {requests.length > 0 && <section className="stack-s" aria-label={tr('Заявки на доступ')}>
            <h2>{tr`Заявки на доступ · ${requests.length}`}</h2>
            <table className="users">
              <tbody>{requests.map((u) => (
                <tr key={u.id}>
                  <td><div className="b">{u.name || u.email}</div><div className="muted small">{tr`${u.email} · зарегистрировался сам`}</div></td>
                  <td>
                    <RoleSelect label={tr`Роль ${u.email}`} value={roles[u.id] ?? u.role} onChange={(r) => pickRole(u, r)} />
                  </td>
                  <td><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <button className="btn sm primary" onClick={() => approve(u)}>{tr('Одобрить')}</button>
                    <button className="btn sm" onClick={() => reject(u)}>{tr('Отклонить')}</button>
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </section>}
          <table className="users" data-set="members">
            <TableHead><th>{tr('Пользователь')}</th><th>{tr('Роль')}</th><th>{tr('Статус')}</th></TableHead>
            <tbody>
              {members.map((u) => (
                <tr key={u.id}>
                  <td><div className="b">{u.name || u.email}</div><div className="muted small">{u.email}</div></td>
                  <td>
                    <RoleSelect label={tr`Роль ${u.email}`} value={roles[u.id] ?? u.role} disabled={u.id === me.id} onChange={(r) => pickRole(u, r)} />
                  </td>
                  <td>
                    {u.id === me.id ? <span className="muted">{tr('это вы')}</span> : (
                      <button className="btn-link" onClick={() => update(u, { is_active: !u.is_active })}>
                        {u.is_active ? tr('Отключить') : tr('Включить')}
                      </button>
                    )}
                    {u.must_change_password && u.is_active && <div className="muted small">{u.password_expired ? tr('истёк срок пароля') : tr('ещё не сменил временный пароль')}</div>}
                    {u.id !== me.id && Boolean(u.active_sessions) && <Sessions count={u.active_sessions ?? 0} onEnd={() => endSessions(u)} />}
                    {u.id !== me.id && u.is_active && <div><button className="btn-link small" onClick={() => setHelping(u)}>{tr('Забыл пароль')}</button></div>}
                    {u.two_factor && <div className="small"><span className="muted">{tr('двухфакторный вход')}{u.id !== me.id && ' · '}</span>
                      {u.id !== me.id && <button className="btn-link" onClick={() => resetTwoFactor(u)}>{tr('Сбросить')}</button>}</div>}
                    {!u.is_active && <div className="small tag-bad-fg">{tr('отключён')}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <form data-set="invite" className="stack-s" onSubmit={invite}>
            <h2>{tr('Пригласить по ссылке')}<Info about={tr('Приглашения и роли')} text={HELP.invite} /></h2>
            <p className="muted small" style={{ margin: 0 }}>{tr('Ссылка одноразовая и действует 7 дней.')}</p>
            <div className="req-edit">
              <input type="email" aria-label={tr('Email приглашённого')} placeholder={tr('email (необязательно)')} title={tr('Если указать email, ссылкой сможет воспользоваться только он')} value={invEmail} onChange={(e) => setInvEmail(e.target.value)} />
              <RoleSelect label={tr('Роль приглашённого')} value={invRole} onChange={setInvRole} />
              <button type="submit" className="btn primary">{tr('Создать ссылку')}</button>
            </div>
          </form>
          {link && (
            <div className="ok-box stack-s" role="status">
              <div>{tr('Ссылка создана. Отправьте её сотруднику: больше она показана не будет.')}</div>
              <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                <input readOnly aria-label={tr('Ссылка-приглашение')} value={link} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1 }} />
                <button type="button" className="btn" onClick={copy}>{copied ? tr('Скопировано') : tr('Копировать')}</button>
              </div>
            </div>
          )}
          {invites.length > 0 && (
            <table className="users">
              <TableHead><th>{tr('Действующие приглашения')}</th><th>{tr('Роль')}</th><th>{tr('До')}</th><th /></TableHead>
              <tbody>{invites.map((i) => (
                <tr key={i.id}>
                  <td className="small">{i.email || <span className="muted">{tr('любой email')}</span>}</td>
                  <td className="small">{ROLE[i.role]}</td>
                  <td className="small">{new Date(i.expires_at).toLocaleDateString(LOCALE)}</td>
                  <td><button className="btn-link tag-bad-fg" onClick={() => revoke(i)}>{tr('Отозвать')}</button></td>
                </tr>
              ))}</tbody>
            </table>
          )}

          <form data-set="add-user" className="stack-s" onSubmit={add}>
            <h2>{tr('Добавить с временным паролем')}</h2>
            <div className="req-edit">
              <input type="email" required aria-label="Email" placeholder="email@company.ru" value={email} onChange={(e) => setEmail(e.target.value)} />
              <RoleSelect label={tr('Роль')} value={role} onChange={setRole} />
              <button type="submit" className="btn primary">{tr('Добавить')}</button>
            </div>
            <input aria-label={tr('Имя')} placeholder={tr('Имя (необязательно)')} value={name} onChange={(e) => setName(e.target.value)} />
          </form>
          {created && (
            <div className="ok-box" role="status">
              {tr`Пользователь ${created.email} создан. Временный пароль:`} <code className="b">{created.password}</code>{tr('. Передайте его лично; при первом входе система попросит сменить пароль. Больше этот пароль не будет показан.')}
            </div>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
    </Sheet>
  )
}

function RoleSelect({ label, value, disabled, onChange }: { label: string; value: Role; disabled?: boolean; onChange: (r: Role) => void }) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Role)}>
      <option value="recruiter">{ROLE.recruiter}</option>
      <option value="admin">{ROLE.admin}</option>
    </select>
  )
}

function Sessions({ count, onEnd }: { count: number; onEnd: () => void }) {
  return (
    <div className="small">
      <span className="muted">{count} {plural(count, 'сеанс', 'сеанса', 'сеансов')} · </span>
      <button className="btn-link" onClick={onEnd}>{tr('Завершить')}</button>
    </div>
  )
}

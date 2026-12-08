import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { UpdateStatus } from '../types'

const CHANNELS = {
  stable: { title: 'Стабильный', text: 'Проверенные версии. Рекомендуется для работы.' },
  beta: { title: 'Бета', text: 'Новые возможности раньше всех. Возможны ошибки: не включайте там, где важна стабильность.' },
} as const

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} МБ`

/** Окно «Настройки программы»: канал и автоматическое скачивание обновлений. */
export function Settings({ onClose }: { onClose: () => void }) {
  const [st, setSt] = useState<UpdateStatus | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => api.updates().then(setSt).catch((e: Error) => setError(e.message)), [])
  useEffect(() => { load() }, [load])
  // Пока идёт проверка или скачивание, обновляем статус.
  useEffect(() => {
    if (!st || st.state === 'idle') return
    const t = setInterval(load, 2000)
    return () => clearInterval(t)
  }, [st, load])

  const run = async (fn: () => Promise<UpdateStatus>) => {
    setError(''); setBusy(true)
    try { setSt(await fn()); setTimeout(load, 800) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const pickChannel = (channel: 'stable' | 'beta') => {
    if (!st || channel === st.channel) return
    if (channel === 'beta' && !confirm('Перейти на бета-канал? Сервер будет получать предварительные версии, в них возможны ошибки. Вернуться на стабильный канал можно в любой момент: стабильная версия установится, когда она станет новее текущей.')) return
    run(() => api.updateUpdates({ channel }))
  }

  const manage = !!st?.can_manage && st.enabled
  const avail = st?.available

  return (
    <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="wizard-card">
        <header className="wizard-head">
          <h1 id="settings-title">Настройки программы</h1>
          <button className="btn-link" onClick={onClose}>Закрыть</button>
        </header>
        <div className="wizard-body stack">
          <section className="stack-s" aria-labelledby="upd-title">
            <h2 id="upd-title">Обновления</h2>
            {!st ? <p className="muted">Загрузка…</p> : <>
              <p>Установлена версия <b>{st.current_version}</b></p>
              {!st.enabled && <p className="contr small">Обновления отключены на сервере (HRA_UPDATES_ENABLED=false).</p>}
              {st.enabled && !st.can_manage && <p className="muted small">Обновления сервера настраивает администратор установки.</p>}
              {st.enabled && !st.signature_configured && <p className="contr small">
                Не настроен ключ проверки подписи релизов, поэтому обновления не скачиваются. См. docs/RELEASING.md.
              </p>}

              <fieldset className="stack-s channel-set" disabled={!manage || busy}>
                <legend className="b">Канал обновлений</legend>
                {(['stable', 'beta'] as const).map((c) => (
                  <label key={c} className={st.channel === c ? 'channel on' : 'channel'}>
                    <input type="radio" name="channel" value={c} checked={st.channel === c} onChange={() => pickChannel(c)} />
                    <span><span className="b">{CHANNELS[c].title}</span><br /><span className="muted small">{CHANNELS[c].text}</span></span>
                  </label>
                ))}
              </fieldset>

              <label className="row check">
                <input type="checkbox" checked={st.auto_download} disabled={!manage || busy}
                  onChange={(e) => run(() => api.updateUpdates({ auto_download: e.target.checked }))} />
                <span>Скачивать обновления автоматически</span>
              </label>
              <p className="muted small">
                Скачанный архив проверяется по подписи и контрольной сумме SHA-256. Установку на сервере выполняет
                скрипт deploy/update.sh (вручную или по таймеру), после чего программа перезапускается.
              </p>

              <div className="stack-s update-box">
                {st.state === 'checking' && <p>Проверяем канал…</p>}
                {st.state === 'downloading' && <p>Скачиваем и проверяем {avail?.version}…</p>}
                {st.state === 'idle' && <>
                  {avail === null && st.last_check_at && !st.last_error && <p>В этом канале ещё нет релизов.</p>}
                  {avail && !avail.newer && <p className="tag-good-fg">Установлена последняя версия канала ({avail.version}).</p>}
                  {avail && avail.newer && st.downloaded_version === avail.version && <p className="tag-good-fg">
                    Версия <b>{avail.version}</b> скачана и проверена. Она будет установлена при следующем запуске deploy/update.sh.
                  </p>}
                  {st.update_available && avail && <p>
                    Доступна версия <b>{avail.version}</b>{avail.channel === 'beta' ? ' (бета)' : ''}, {mb(avail.size)}.{' '}
                    {manage && <button className="btn-link" disabled={busy} onClick={() => run(() => api.checkUpdates(true))}>Скачать</button>}
                  </p>}
                  {avail?.notes_url && <a href={avail.notes_url} target="_blank" rel="noreferrer" className="small">Что нового в {avail.version}</a>}
                </>}
                {st.last_error && <p className="error-box small" role="alert">{st.last_error}</p>}
                <div className="row">
                  {manage && <button className="btn" disabled={busy || st.state !== 'idle'} onClick={() => run(() => api.checkUpdates(false))}>Проверить сейчас</button>}
                  <span className="muted small">
                    {st.last_check_at ? `Последняя проверка: ${new Date(st.last_check_at).toLocaleString('ru-RU')}` : 'Ещё не проверялось'}
                  </span>
                </div>
              </div>
            </>}
          </section>
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  )
}

import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { crashIssueUrl, crashQueue, crashText, dropAll, dropCrash, loadSaved, onCrash, reportOf, type CrashReport } from '../crash'
import { usePrefs } from './Appearance'
import { Sheet } from './Overlay'
import { SetGroup, SetRow, Toggle } from './SettingsUI'
import { useUnsaved } from './Unsaved'

const WHAT = 'В отчёте только версия, система, вид ошибки и места в коде. Резюме, данных кандидатов, текстов ошибок, путей к файлам, паролей и ключей в нём нет.'

/** После сбоя показывает отчёт и предлагает его отправить: по одному разу для каждого сбоя. */
export function CrashPrompt() {
  const { prefs, ready } = usePrefs()
  const queue = useSyncExternalStore(onCrash, crashQueue)
  const ask = prefs.ui.crash_reports
  useEffect(() => { if (ready) loadSaved() }, [ready])
  useEffect(() => { if (ready && !ask && queue.length) dropAll() }, [ready, ask, queue])
  const r = queue[0]
  if (!ready || !ask || !r) return null
  return (
    <Sheet key={crashText(r)} title="Произошёл сбой" onClose={dropCrash}
      foot={<><button className="btn" onClick={dropCrash}>Не отправлять</button><SendLink report={r} onSent={dropCrash} /></>}>
      <p style={{ margin: 0 }}>Отправьте отчёт разработчику, чтобы ошибку исправили. Откроется GitHub с готовым обращением:
        проверьте его и нажмите «Create» (нужна учётная запись GitHub). Обращение увидят все.</p>
      <pre className="crash-text" tabIndex={0} aria-label="Текст отчёта">{crashText(r)}</pre>
      <p className="muted small" style={{ margin: 0 }}>{WHAT} Больше не спрашивать: «Настройки → О программе → Отчёты о сбоях».</p>
    </Sheet>
  )
}

function SendLink({ report, onSent }: { report: CrashReport; onSent?: () => void }) {
  // Переход по ссылке должен начаться до того, как окно с ней исчезнет.
  return <a className="btn primary" href={crashIssueUrl(report)} target="_blank" rel="noreferrer" onClick={() => setTimeout(() => onSent?.())}>Отправить через GitHub</a>
}

/** «О программе → Отчёты о сбоях». */
export function CrashSettings() {
  const { prefs, saveUI } = usePrefs()
  const [draft, setDraft] = useState<boolean | null>(null)
  const saved = prefs.ui.crash_reports
  const on = draft ?? saved
  useUnsaved(on !== saved, async () => { await saveUI({ crash_reports: on }); setDraft(null) }, () => setDraft(null))
  return (
    <SetGroup title="Отчёты о сбоях" note={WHAT}>
      <SetRow title="Предлагать отправить отчёт после сбоя"
        hint={on ? 'Программа покажет отчёт и откроет готовое обращение на GitHub. Без вашего согласия ничего не уходит.' : 'Программа не спрашивает, отчёты никуда не уходят.'}>
        <Toggle label="Предлагать отправить отчёт после сбоя" checked={on} onChange={setDraft} />
      </SetRow>
    </SetGroup>
  )
}

/** Ошибка отрисовки не оставляет пустое окно: показываем, что случилось, и кнопку «Открыть заново». */
export class CrashBoundary extends Component<{ children: ReactNode }, { failed: boolean; report: CrashReport | null }> {
  state = { failed: false, report: null as CrashReport | null }
  static getDerivedStateFromError(e: unknown) { return { failed: true, report: reportOf(e) } }
  render() {
    const { failed, report } = this.state
    if (!failed) return this.props.children
    return (
      <div className="empty" role="alert" style={{ minHeight: '100vh' }}>
        <div className="stack" style={{ maxWidth: 620, padding: 24, textAlign: 'left' }}>
          <h1>Интерфейс не смог открыться</h1>
          <p style={{ margin: 0 }}>Сохранённые данные не изменились. Откройте программу заново; если ошибка повторится, отправьте отчёт разработчику через GitHub.</p>
          {report && <><pre className="crash-text" tabIndex={0} aria-label="Текст отчёта">{crashText(report)}</pre>
            <p className="muted small" style={{ margin: 0 }}>{WHAT}</p></>}
          <div className="row"><button className="btn" onClick={() => location.reload()}>Открыть заново</button>{report && <SendLink report={report} />}</div>
        </div>
      </div>
    )
  }
}

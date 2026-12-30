import { inBackground } from '../inBackground'
import { tr } from '../i18n'
import { HELP } from '../help'
import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { crashIssueUrl, crashQueue, crashText, dropAll, dropCrash, loadSaved, onCrash, reportOf, type CrashReport } from '../crash'
import { usePrefs } from './Appearance'
import { Sheet } from './Overlay'
import { AppFrame } from './TitleBar'
import { SetGroup, SetRow, Toggle } from './SettingsUI'
import { useUnsaved } from './Unsaved'

const WHAT = tr('В отчёте только версия, система, вид ошибки и места в коде. Резюме, данных кандидатов, текстов ошибок, путей к файлам, паролей и ключей в нём нет.')

/** После сбоя показывает отчёт и предлагает его отправить: по одному разу для каждого сбоя. */
export function CrashPrompt() {
  const { prefs, ready } = usePrefs()
  const queue = useSyncExternalStore(onCrash, crashQueue)
  const ask = prefs.ui.crash_reports
  useEffect(() => { if (ready) inBackground(loadSaved()) }, [ready])
  useEffect(() => { if (ready && !ask && queue.length) dropAll() }, [ready, ask, queue])
  const report = queue[0]
  if (!ready || !ask || !report) return null
  return (
    <Sheet key={crashText(report)} title={tr('Произошёл сбой')} onClose={dropCrash}
      foot={<><button className="btn" onClick={dropCrash}>{tr('Не отправлять')}</button><SendLink report={report} onSent={dropCrash} /></>}>
      <p style={{ margin: 0 }}>{tr('Отправьте отчёт разработчику, чтобы ошибку исправили. Откроется GitHub с готовым обращением: проверьте его и нажмите «Create» (нужна учётная запись GitHub). Обращение увидят все.')}</p>
      <CrashText report={report} />
      <p className="muted small" style={{ margin: 0 }}>{tr`${WHAT} Больше не спрашивать: «Настройки → О программе → Отчёты о сбоях».`}</p>
    </Sheet>
  )
}

// Поле только для чтения: длинный текст прокручивается и копируется с клавиатуры, экранный диктор читает подпись.
function CrashText({ report }: { report: CrashReport }) {
  const text = crashText(report)
  return <textarea className="crash-text" readOnly rows={Math.min(14, text.split('\n').length)} aria-label={tr('Текст отчёта')} value={text} />
}

function SendLink({ report, onSent }: { report: CrashReport; onSent?: () => void }) {
  // Переход по ссылке должен начаться до того, как окно с ней исчезнет.
  return <a className="btn primary" href={crashIssueUrl(report)} target="_blank" rel="noreferrer" onClick={() => setTimeout(() => onSent?.())}>{tr('Отправить через GitHub')}</a>
}

/** «О программе → Отчёты о сбоях». */
export function CrashSettings() {
  const { prefs, saveUI } = usePrefs()
  const [draft, setDraft] = useState<boolean | null>(null)
  const saved = prefs.ui.crash_reports
  const on = draft ?? saved
  useUnsaved(on !== saved, async () => { await saveUI({ crash_reports: on }); setDraft(null) }, () => setDraft(null))
  return (
    <SetGroup anchor="crash" title={tr('Отчёты о сбоях')} info={HELP.crash}>
      <SetRow title={tr('Предлагать отправить отчёт после сбоя')} hint={tr('Без вашего согласия ничего не отправляется.')}>
        <Toggle label={tr('Предлагать отправить отчёт после сбоя')} checked={on} onChange={setDraft} />
      </SetRow>
    </SetGroup>
  )
}

/** Ошибка отрисовки не оставляет пустое окно: показываем, что случилось, и кнопку «Открыть заново». */
export class CrashBoundary extends Component<{ children: ReactNode }, { failed: boolean; report: CrashReport | null }> {
  override state = { failed: false, report: null as CrashReport | null }
  static getDerivedStateFromError(e: unknown) { return { failed: true, report: reportOf(e) } }
  override render() {
    const { failed, report } = this.state
    if (!failed) return this.props.children
    return <AppFrame><CrashScreen report={report} /></AppFrame>
  }
}

function CrashScreen({ report }: { report: CrashReport | null }) {
  return (
    <div className="empty" role="alert" style={{ minHeight: '100%' }}>
      <div className="stack" style={{ maxWidth: 620, padding: 24, textAlign: 'left' }}>
        <h1>{tr('Интерфейс не смог открыться')}</h1>
        <p style={{ margin: 0 }}>{tr('Сохранённые данные не изменились. Откройте программу заново; если ошибка повторится, отправьте отчёт разработчику через GitHub.')}</p>
        {report && <><CrashText report={report} />
          <p className="muted small" style={{ margin: 0 }}>{WHAT}</p></>}
        <div className="row"><button className="btn" onClick={() => location.reload()}>{tr('Открыть заново')}</button>{report && <SendLink report={report} />}</div>
      </div>
    </div>
  )
}

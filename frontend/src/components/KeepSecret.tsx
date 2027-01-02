import { useState } from 'react'
import { tr } from '../i18n'
import { useLater } from '../later'
import { Icon } from './Icon'

// Коды, которые показываются один раз: скопировать или сохранить файлом.
export function KeepButtons({ value, file, fileName }: { value: string; file: string; fileName: string }) {
  const [copied, setCopied] = useState(false)
  const later = useLater()
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); later(() => setCopied(false), 2000) } catch { /* буфер недоступен */ }
  }
  const save = () => {
    const url = URL.createObjectURL(new Blob([file], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <div className="row">
      <button type="button" className="btn" onClick={copy}><Icon name={copied ? 'check' : 'copy'} />{copied ? tr('Скопировано') : tr('Копировать')}</button>
      <button type="button" className="btn" onClick={save}><Icon name="download" />{tr('Сохранить в файл')}</button>
    </div>
  )
}

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons.tsx'

// Menu commands can finish after the menu has closed, even with no chat open.
// A retry clears its own previous result without hiding another command's.
type Result = { ok: boolean; label: string }
let report: Dispatch<SetStateAction<Result | null>> | undefined

// A pending command belongs to the window that started it.
export function noticeGuard() {
  const owner = report
  return () => owner === report
}

export function showActionResult(ok: boolean, label: string) {
  const result = { ok, label }
  report?.(result)
  return () => report?.(current => current === result ? null : current)
}

export function ActionNotice() {
  const [result, show] = useState<Result | null>(null)
  useEffect(() => {
    report = show
    return () => { report = undefined }
  }, [])
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => show(current => current === result ? null : current), 3000)
    return () => window.clearTimeout(timer)
  }, [result])
  return result && createPortal(
    <div role={result.ok ? 'status' : 'alert'} className="copy-notice">
      <Icon name={result.ok ? 'check' : 'error'} size={16} />{result.label}
    </div>, document.body,
  )
}

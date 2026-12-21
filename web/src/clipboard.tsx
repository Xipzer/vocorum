import { useEffect, useRef, useState } from 'react'
import { noticeGuard, showActionResult } from './action-notice.tsx'

// A menu has normally closed by the time the clipboard answers. Show its
// result over the current view, without keeping any copied content there.
let dismiss: (() => void) | undefined
let latest = 0

export function showCopyResult(ok: boolean, label: string) {
  latest++
  dismiss = showActionResult(ok, label)
}

// Text and images share one clipboard. Retire the previous notice at the
// next press, even if that write is refused or finishes out of order.
export function beginCopy() {
  const attempt = ++latest
  const current = noticeGuard()
  dismiss?.()
  return () => attempt === latest && current()
}

export async function copyText(text: string, label = 'Copied', current?: () => boolean) {
  if (current && !current()) return false
  const latest = beginCopy()
  const valid = () => latest() && (!current || current())
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    if (valid()) dismiss = showActionResult(false, 'Could not copy. Try again.')
    return false
  }
  if (!valid()) return false
  if (label) dismiss = showActionResult(true, label)
  return true
}

// Buttons that stay on screen have their own success mark. A second press
// clears that mark immediately, even when the next write fails.
export function useCopyMark() {
  const [copied, setCopied] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async (text: string) => {
    window.clearTimeout(timer.current)
    setCopied(null)
    if (!await copyText(text, '')) return
    setCopied(text)
    timer.current = window.setTimeout(() => setCopied(null), 1500)
  }
  return { copied, copy }
}

import { useEffect, useRef, useState } from 'react'
import { store } from './store.ts'
import { haptic } from './haptics.ts'

// A menu has normally closed by the time the clipboard answers. Show its
// result over the current view, without keeping any copied content there.
let dismiss: (() => void) | undefined
let latest = 0
const pill = (ok: boolean, label: string) => (ok ? store.notice(label, undefined, { pill: true }) : store.fail(label, { pill: true }))

export function showCopyResult(ok: boolean, label: string) {
  latest++
  haptic(ok ? 'light' : 'error')
  dismiss = pill(ok, label)
}

// Text and images share one clipboard. Retire the previous notice at the
// next press, even if that write is refused or finishes out of order.
export function beginCopy() {
  const attempt = ++latest
  const current = store.noticeWindow()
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
    if (valid()) { haptic('error'); dismiss = pill(false, 'Could not copy. Try again.') }
    return false
  }
  if (!valid()) return false
  haptic('light')
  if (label) dismiss = pill(true, label)
  return true
}

// A link copied from a share sheet is an address and no text: iPhone and iPad read '' as the text of it, and only its items
// say more. They are asked at once then, as a second question in one press is refused.
async function clipboardText() {
  if (!window.ClipboardItem?.supports?.('text/uri-list')) return navigator.clipboard.readText()
  for (const item of await navigator.clipboard.read()) for (const type of ['text/plain', 'text/uri-list']) {
    const text = item.types.includes(type) && await (await item.getType(type)).text()
    if (text) return text
  }
  return ''
}

/** The text on the clipboard, asked for in the press itself: only there do iPhone and iPad offer their own Paste. Null where it
 *  was refused, where another press came after it, and where there is none, which is said. */
export async function copiedText() {
  const valid = beginCopy()
  const text = await clipboardText().catch(() => null)
  if (text === null || !valid()) return null
  if (text.trim()) return text
  dismiss = store.notice('Nothing to paste', undefined, { pill: true, plain: true })
  return null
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

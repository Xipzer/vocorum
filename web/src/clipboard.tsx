import { createContext, useEffect, useRef, useState } from 'react'
import { store } from './store.ts'
import { haptic } from './haptics.ts'
import { W } from './menu-words.ts'
import type { SheetAction } from './Sheet.tsx'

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

// Every copy goes through here: it says how it went once, and only while no later press has taken its place.
async function told(write: (wanted: () => boolean) => Promise<unknown>, label: string, current?: () => boolean) {
  if (current && !current()) return false
  const latest = beginCopy()
  const valid = () => latest() && (!current || current())
  try {
    await write(valid)
  } catch {
    if (valid()) { haptic('error'); dismiss = pill(false, 'Could not copy. Try again.') }
    return false
  }
  if (!valid()) return false
  haptic('light')
  if (label) dismiss = pill(true, label)
  return true
}
export const copyText = (text: string, label = 'Copied', current?: () => boolean) => told(() => navigator.clipboard.writeText(text), label, current)

/** What a copy holds. `box`: the same for Vocorum's own message box, with the ids that its names stand for. `html`: with its look. */
export type Words = { text: string; box: string; html?: string }
/** Words that are still to be fetched, asked for in the press itself. */
export type LateWords = () => Promise<Words>
/** What a row says, asked of it as it is pressed. */
export type Says = (row: HTMLElement) => Words | LateWords | null
/** The row that a menu in it stands for (copy-menu.tsx). */
export const RowSays = createContext<Says | null>(null)
/** Words that name nobody. */
export const justText = (text: string): Words => ({ text, box: text })

const blob = (text: string, type = 'text/plain') => new Blob([text], { type })
const takesItems = () => typeof ClipboardItem === 'function' && Boolean(navigator.clipboard?.write)
// Safari lets a page copy only within the press itself: a text that comes from the hub is copied as the promise of it. One that
// comes when he has copied something else (`wanted`) takes nothing away from that.
export async function copySoon(text: Promise<string>, wanted = () => true) {
  const came = text.then((words) => { if (wanted()) return words; throw new Error('Something else was copied.') })
  if (!takesItems()) return navigator.clipboard.writeText(await came)
  const words = came.then((text) => blob(text))
  void words.catch(() => {}) // The clipboard may refuse before it reads them.
  await navigator.clipboard.write([new ClipboardItem({ 'text/plain': words })])
}
// Numbers, Mail and Word take the look of it. Where a page may write words alone, those.
async function copyBoth(text: string, html: string) {
  if (takesItems()) try {
    return await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob(text), 'text/html': blob(html, 'text/html') })])
  } catch { /* Refused as a whole: the words are tried by themselves. */ }
  await navigator.clipboard.writeText(text)
}

// So long he waits for words that come. Later he is elsewhere, and they would take the place of what he has copied there.
const LATE_MS = 15_000
const inTime = <T,>(words: Promise<T>) => new Promise<T>((done, fail) => {
  const late = setTimeout(() => fail(new Error('No words came in time.')), LATE_MS)
  void words.then(done, fail).finally(() => clearTimeout(late))
})

/** Copies the words of a message, of a file or of a selection. */
export const copyWords = (words: Words | LateWords) => told(async (wanted) => {
  if (typeof words !== 'function') {
    await (words.html ? copyBoth(words.text, words.html) : navigator.clipboard.writeText(words.text))
    return copiedHere(words)
  }
  const came = inTime(words())
  await copySoon(came.then(({ text }) => text), wanted)
  copiedHere(await came)
}, 'Copied')

/** Copy Text, the first of its group in every menu that has it; none where there are no words. */
export const textItem = (words: Words | LateWords | null): SheetAction[] =>
  words ? [{ label: W.copyText, icon: 'copy', duringTap: true, run: () => void copyWords(words) }] : []

// The last words copied here, on this page alone: another program has the names, and Vocorum's own message box whom they mean.
let last: Words | undefined
export const copiedHere = (words: Words) => { last = words }
store.onViewerChange(() => { last = undefined })
/** A text that is pasted, as the message box takes it: one that was copied here has its ids again. */
export const pastedWords = (text: string) => (last && last.text === text.replace(/\r\n/g, '\n') ? last.box : text)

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

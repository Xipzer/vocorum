// As Discord: what is typed or pasted with no field focused goes to the open chat's message box.
// With a thread beside its channel (split view) that is the box of the pane last clicked or
// focused, or the thread pane just opened; using the channel list or the server rail goes back
// to the main chat, and so does closing the pane.

import { useEffect, type RefObject } from 'react'
import { boxWords } from './box-names.ts'
import { takesTaps } from './dead-taps.ts'
import { selects } from './gesture.ts'
import { layerOpen } from './layers.ts'
import { listen } from './perf.ts'
import { isDesktop, isPhone, keepCaret } from './viewport.ts'

let pane: Element | null = null
// A box never focused has no caret of its own yet: typing or a paste goes at the end of its draft.
const placed = new WeakSet<EventTarget>()
if (typeof document !== 'undefined') {
  const touch = (e: Event) => {
    if (e.type === 'focusin' && e.target) placed.add(e.target)
    const el = e.target instanceof Element ? e.target : null
    const chat = el?.closest('.chat')
    if (chat) pane = chat
    else if (el?.closest('.sidebar, .rail')) pane = null
  }
  document.addEventListener('pointerdown', touch, true)
  document.addEventListener('focusin', touch, true)
}

/** While `take`, the pane in `ref` is the last used from when it opens. */
export function usePane(ref: RefObject<HTMLElement | null>, take: boolean) {
  useEffect(() => {
    if (take && ref.current) pane = ref.current
  }, [ref, take])
}

/** The message box that typing or a paste with no field focused goes to, if there is one. */
export function messageBox(): HTMLTextAreaElement | null {
  if (pane?.isConnected) return pane.querySelector<HTMLTextAreaElement>('.composer textarea')
  return document.querySelector<HTMLTextAreaElement>('.chat:not(.split) .composer textarea') ?? document.querySelector<HTMLTextAreaElement>('.chat .composer textarea')
}

/** Focus the box: at the caret it had, or the end of its draft if it never had focus. */
export function focusBox(box: HTMLTextAreaElement) {
  const fresh = !placed.has(box)
  box.focus()
  if (fresh) box.setSelectionRange(box.value.length, box.value.length)
}

// It has the keyboard only because nothing else has it: until he writes there or goes to it himself, the app's own keys (Inbox,
// Members, a server's number) are what they are with no field in use, not Italic, Underline or a digit.
let lent: HTMLTextAreaElement | null = null
export const lentBox = (at: EventTarget | null) => lent !== null && at === lent
/** Give the box the keyboard as a chat is gone to by a key, or what was open over it closes. */
export function lendBox(box: HTMLTextAreaElement) {
  focusBox(box)
  if (document.activeElement !== box) return
  lent = box
  const over = new AbortController(), end = () => { if (lent === box) lent = null; over.abort() }
  for (const what of ['input', 'pointerdown']) box.addEventListener(what, end, { signal: over.signal })
  box.addEventListener('keydown', (e) => { if (e.key === 'Tab') end() }, { signal: over.signal })
}

/** A box over the page with the field's shape and words, up to `end`. */
function mirrorOf(el: HTMLTextAreaElement, end?: number) {
  const style = getComputedStyle(el)
  const mirror = document.createElement('div')
  for (const prop of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'direction', 'textAlign'] as const) mirror.style[prop] = style[prop]
  mirror.style.position = 'absolute'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = 'break-word'
  mirror.textContent = el.value.slice(0, end)
  return mirror
}

// Pixel position of a caret offset inside a textarea (a mirror element with the same box).
export function caretPoint(el: HTMLTextAreaElement, offset: number) {
  const mirror = mirrorOf(el, offset)
  mirror.style.visibility = 'hidden'
  const mark = document.createElement('span')
  mark.textContent = '\u200b'
  mirror.appendChild(mark)
  document.body.appendChild(mirror)
  const r = el.getBoundingClientRect()
  const x = r.left + mark.offsetLeft - el.scrollLeft
  const y = r.top + mark.offsetTop - el.scrollTop
  mirror.remove()
  return { x, y }
}

// The knobs at both ends of what he selected in a field stand partly outside it, and a finger takes them from further off still
// (44 points round each end, as WebKit has it): over the message above the box, where it began a reply or opened that message's menu.
const KNOB = 44
if (typeof document !== 'undefined') listen(document, 'touchstart', (e) => {
  const el = document.activeElement, t = e.touches[0]
  if (!t || e.touches.length > 1 || !(el instanceof HTMLTextAreaElement) || el.selectionStart === el.selectionEnd) return
  if (e.target instanceof Element && e.target.closest('button, a')) return
  const { top, bottom } = el.getBoundingClientRect(), line = parseFloat(getComputedStyle(el).lineHeight) || 0
  if (t.clientY < top - KNOB || t.clientY > bottom + KNOB) return
  if ([el.selectionStart, el.selectionEnd].some((at) => {
    const { x, y } = caretPoint(el, at)
    return Math.abs(t.clientX - x) <= KNOB && t.clientY >= y - KNOB && t.clientY <= y + line + KNOB
  })) selects()
}, { capture: true, passive: true })

/** The place in the field's words nearest to a point beside them, as the browser finds it for a press on them. */
function caretNear(el: HTMLTextAreaElement, x: number, y: number) {
  const r = el.getBoundingClientRect(), { paddingTop, paddingBottom } = getComputedStyle(el)
  const top = r.top + parseFloat(paddingTop), foot = r.bottom - parseFloat(paddingBottom)
  const px = Math.min(Math.max(x, r.left + 1), r.right - 1), py = Math.min(Math.max(y, top + 1), Math.max(top + 1, foot - 1))
  const mirror = mirrorOf(el)
  Object.assign(mirror.style, { position: 'fixed', left: `${r.left - el.scrollLeft}px`, top: `${r.top - el.scrollTop}px`, zIndex: '2147483647', opacity: '0', userSelect: 'text', webkitUserSelect: 'text' })
  document.body.appendChild(mirror)
  const spot = 'caretPositionFromPoint' in document ? document.caretPositionFromPoint(px, py) : null
  const range = spot ? null : (document as Document).caretRangeFromPoint?.(px, py)
  const node = spot?.offsetNode ?? range?.startContainer, words = mirror.firstChild
  let at = spot?.offset ?? range?.startOffset ?? 0
  if (node && node === words && at > 0 && at < el.value.length) {
    // The end of a line that wraps is also the start of the next, and there the field would draw the caret.
    const next = document.createRange()
    next.setStart(node, at)
    next.setEnd(node, at + 1)
    if (([...next.getClientRects()].at(-1)?.top ?? 0) > py) at--
  }
  mirror.remove()
  return node && node === words ? at : null
}

// What is empty round the field is the field's: a press there puts the caret where it stood, or at the end of the words. A
// mouse has the whole foot for that. Under a finger it is the box as it is drawn, and the chat's edge round it stays empty;
// where the caret is in the field already, it goes to the words beside the finger, as a press on them would take it.
// Only the ground itself counts, never what stands on it (a button, a line, a file), and only a press that began there.
const FOOT = '.chat-foot, .dock-foot', BOX = '.composer-box, .composer, .inline-ways'
// On a wide screen the box is drawn round the files too; on a phone they stand over it.
const WIDE = `.footer, .upload-tiles, .upload-row, ${BOX}`
function fieldRound(on: EventTarget | null) {
  if (!(on instanceof Element) || !on.matches(isPhone() ? BOX : isDesktop() ? `${FOOT}, ${WIDE}` : WIDE)) return null
  const foot = on.closest(FOOT) ?? on.closest('.footer') ?? on.closest('.composer')
  // Under a recording the field is in the page and not in the box; a phone's box holds an edit's in place of its own.
  const fields = foot?.querySelectorAll<HTMLTextAreaElement>('.composer textarea:not(:disabled, [data-recording])') ?? []
  return [...fields].find((field) => field.getClientRects().length) ?? null
}
if (typeof document !== 'undefined') {
  const SLOP = 10
  let began: MouseEvent | null = null, wrote = false
  document.addEventListener('mousedown', (e) => {
    // With Shift it is the end of the words he picks.
    began = e.button === 0 && !e.shiftKey && fieldRound(e.target) ? e : null
    // Under a finger the caret stays, and its keyboard. With a mouse words can be picked from here on, so the browser has its
    // way: the caret goes, and comes back with the click.
    wrote = began !== null && !isDesktop() && document.activeElement === fieldRound(e.target)
    if (began && !isDesktop()) keepCaret(e)
  })
  document.addEventListener('click', (e) => {
    const from = began
    began = null
    const field = from && !e.defaultPrevented && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) <= SLOP && fieldRound(e.target)
    if (!field) return
    focusBox(field)
    const at = wrote && field.value && field.dataset['composing'] === undefined ? caretNear(field, e.clientX, e.clientY) : null
    if (at !== null) field.setSelectionRange(at, at)
  })
  takesTaps((on) => fieldRound(on) !== null)
}

// A page's first Tab belongs to its skip link. Only return directly to a
// draft if this specific field already had a caret (including after a lift).
export function resumeBox() {
  const box = messageBox()
  return box && placed.has(box) && !box.disabled && box.getClientRects().length ? box : null
}

/** Recording temporarily replaces the field. Its replacement still has a
 *  deliberate selection, even before Tab or a delegated paste focuses it. */
export function keepSelection(box: HTMLTextAreaElement | null) {
  if (!box || !placed.has(box)) return null
  const { value, selectionStart, selectionEnd, selectionDirection } = box
  return (next: HTMLTextAreaElement) => {
    if (next.value !== value) return
    next.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
    placed.add(next)
  }
}

// A quote or a page's text put into the box is no key he pressed, though WebKit says its input event is trusted.
const inserting = new WeakSet<HTMLTextAreaElement>()
export const insertedInput = (box: HTMLTextAreaElement) => inserting.has(box)

/** Put `text` in place of what stands from `start` to `end`, as the browser's own edit: Undo takes it
 *  back and Redo brings it again, where a value the page sets ends the field's history. False where the
 *  browser cannot (the field is not focused, an input method holds it): the caller then sets the value. */
export function editBox(box: HTMLTextAreaElement, start: number, end: number, text: string): boolean {
  if (document.activeElement !== box || box.disabled || box.readOnly || box.dataset['composing'] !== undefined) return false
  box.setSelectionRange(start, end)
  inserting.add(box)
  const was = box.value
  let heard = false
  const hear = () => { heard = true }
  byPage = true
  box.addEventListener('input', hear)
  try {
    const done = text ? document.execCommand('insertText', false, text) : start === end || document.execCommand('delete')
    // Within words an input method puts in, Chromium holds the event back until they are, and by then the old value would
    // have been drawn over the new one. Its own, when it comes, finds nothing changed.
    if (!heard && box.value !== was) box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: text ? 'insertText' : 'deleteContent', data: text || null }))
    return done
  } finally {
    byPage = false
    box.removeEventListener('input', hear)
    inserting.delete(box)
  }
}

// While the page types: a paste, a quote. None of it is the keyboard's.
let byPage = false
/** Text at the caret of the focused field, as if typed: the browser's own edit, else the value and the event that goes with it. */
export function typeAtCaret(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  byPage = true
  try { if (document.execCommand('insertText', false, text)) return } finally { byPage = false }
  field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end')
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Put text into the open chat's message box at its caret, as if typed; false when there is no box to take it. */
export function typeIntoBox(words: string, box = messageBox()): boolean {
  if (!box || box.disabled || box.readOnly) return false
  focusBox(box)
  const { value, selectionStart: start, selectionEnd: end, dataset } = box
  const text = 'guild' in dataset ? boxWords(words, dataset['guild'], value.slice(0, start).slice(-2), value.slice(end, end + 2)) : words
  inserting.add(box)
  try {
    typeAtCaret(box, text)
  } finally {
    inserting.delete(box)
  }
  return true
}

// What each box does with a command that is pressed by its name in the chat over it (Composer.tsx).
const takers = new WeakMap<HTMLTextAreaElement, (name: string) => void>()
export const takesCommands = (box: HTMLTextAreaElement | null, take: (name: string) => void) => { if (box) takers.set(box, take) }
/** Put a command into the open chat's message box, for him to run. */
export function commandIntoBox(name: string) {
  const box = messageBox()
  if (!box || box.disabled || box.readOnly) return
  focusBox(box)
  takers.get(box)?.(name)
}

/** A field takes its own typing and pastes. */
export const editable = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

if (typeof document !== 'undefined') {
  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented || editable(e.target) || layerOpen() || !e.clipboardData) return
    const box = messageBox()
    if (!box || box.disabled || box.readOnly) return
    e.preventDefault()
    focusBox(box)
    // The box's own paste handling first (files become attachments); then the text at its caret.
    const again = new ClipboardEvent('paste', { clipboardData: e.clipboardData, bubbles: true, cancelable: true })
    if (!box.dispatchEvent(again)) return
    const text = e.clipboardData.getData('text/plain')
    if (text) typeAtCaret(box, text)
  })
}

// An iPhone's keyboard makes signs prettier by itself: "--" is a dash and straight quotes are curly. In a sentence that is what he
// wants, in a command and in code it is another command. They are put right as he types them, where he sees it, and not as the
// words go out: what is pasted there may have such signs on purpose. The page cannot ask the keyboard to leave them: WebKit
// reads that of a field only as it gets the focus.
const TYPED: Record<string, string> = { '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u2014': '--', '\u2026': '...' }
const PRETTY = new RegExp(`[${Object.keys(TYPED).join('')}]`, 'g')
/** Whether what is typed after these words is a command's or a code block's, or stands between backticks in its line. */
export function inCode(ahead: string) {
  if (/^\/[\w-]+\s/.test(ahead)) return true
  const parts = ahead.split('```')
  if (parts.length % 2 === 0) return true
  let open = 0
  for (const [run] of parts.at(-1)!.split('\n').at(-1)!.matchAll(/`+/g)) open = !open ? run.length : open === run.length ? 0 : open
  return open > 0
}
if (typeof document !== 'undefined' && navigator.maxTouchPoints > 0) document.addEventListener('beforeinput', (e) => {
  const box = e.target
  if (!(box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) || byPage || !e.isTrusted || !e.cancelable || !e.data || e.isComposing) return
  if (e.inputType !== 'insertText' && e.inputType !== 'insertReplacementText') return
  const meant = e.data.replace(PRETTY, (sign) => TYPED[sign]!)
  if (meant === e.data || !inCode(box.value.slice(0, box.selectionStart ?? 0))) return
  e.preventDefault()
  e.stopImmediatePropagation()
  typeAtCaret(box, meant)
}, true)

// Safari's engine keeps a field's steps when the page sets its value (a message sent, a draft put back),
// and its Undo and Redo then work words of before into the new ones. Every field remembers what it held at
// each step since the page last set it, and takes none back beyond that. Chromium forgets the steps itself.
// `beyond`: older steps it was asked for and refused. Redo has them first, so they are passed over.
type Steps = { held: number[]; at: number; beyond: number }
const steps = new WeakMap<EventTarget, Steps>()
const sum = (text: string) => {
  let n = text.length
  for (let i = 0; i < text.length; i++) n = (Math.imul(n, 31) + text.charCodeAt(i)) | 0
  return n
}
const field = (target: EventTarget | null) => (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement ? target : null)

if (typeof document !== 'undefined') {
  document.addEventListener('beforeinput', (e) => {
    const box = field(e.target)
    if (!box) return
    let own = steps.get(box)
    const now = sum(box.value)
    if (!own || own.held[own.at] !== now) steps.set(box, own = { held: [now], at: 0, beyond: 0 })
    if (e.inputType === 'historyUndo' && own.at === 0) {
      e.preventDefault()
      own.beyond++
    } else if (e.inputType === 'historyRedo' && (own.beyond || own.at === own.held.length - 1)) {
      e.preventDefault()
      if (own.beyond && own.beyond--) setTimeout(() => document.execCommand('redo'))
    }
  }, true)
  document.addEventListener('input', (e) => {
    const box = field(e.target), own = box && steps.get(box)
    if (!box || !own) return
    const now = sum(box.value), type = (e as InputEvent).inputType
    const was = box.value, onlySpaces = box instanceof HTMLTextAreaElement && Boolean(was) && !was.trim()
    // When the event is over: Safari's engine puts a step with the others only then.
    const next = (edit: () => unknown) => void setTimeout(() => { if (box.value === was) edit() })
    if (type === 'historyUndo' || type === 'historyRedo') {
      const undo = type === 'historyUndo', to = undo ? own.held.lastIndexOf(now, own.at - 1) : own.held.indexOf(now, own.at + 1)
      if (to < 0) return void steps.set(box, { held: [now], at: 0, beyond: 0 })
      own.at = to
      // Not a step to stop at: see below.
      if (onlySpaces && (undo ? to > 0 : to < own.held.length - 1)) next(() => document.execCommand(undo ? 'undo' : 'redo'))
      return
    }
    own.held.length = own.at + 1
    own.beyond = 0
    own.at = own.held.push(now) - 1
    // Only spaces and line ends are left of what he cut or deleted: they go with it, so that a box that looks empty is empty.
    // Not while he drags them: they come back at the drop.
    if (onlySpaces && type?.startsWith('delete') && type !== 'deleteByDrag') next(() => editBox(box, 0, was.length, ''))
  }, true)
}

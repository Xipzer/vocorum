// A key presses what it went down on, once. Two things a held Enter or Space would otherwise do:
// - repeat: a button under a held Enter is clicked again for every repeat the keyboard sends, so one
//   long press armed and then confirmed, opened a question and then answered it, or sent a choice
//   again each time the answer came back;
// - land elsewhere: the key that opened a menu, a question or a dialog is still down when the focus
//   has moved into it, and what it then reaches is pressed by a key that began on another control.
//
// The rule is one listener, for the whole app: a repeated Enter or Space on a control (a button, a
// link, a menu item, a tab, a summary) does nothing. No click, and no handler below the window hears
// it. Typing is left alone: a field or an editable text keeps every repeat, and so is a Space held on a
// link, which presses nothing and scrolls the page. A control that is meant
// to step while the key is held (the next picture, the next page) says so with `data-key-repeat`, on
// itself or on its group.
//
// Two things the listener cannot see are named for the places that need them: `pressOnce` (a held
// Enter in a field of a form sends the form: a dialog passes its keys through it) and `strayPress`
// (a click made by a key whose press began on another control: a sheet's items ask it). That one
// needs no repeat: a browser sends an Enter's click to what has the focus after its key-down was
// handled, so a key-down that opens a sheet and moves the focus into it would press the sheet's item.
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'

const LINES = 'textarea, [contenteditable]:not([contenteditable="false"])'
export const FIELD = `input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio]), select, ${LINES}`
const CONTROL = 'button, a[href], area[href], summary, input[type=button], input[type=submit], input[type=reset], [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=tab]'
// Space never presses a link: on one it scrolls the page, and held it goes on scrolling.
const LINK = 'a[href], area[href], [role=link]'
const REPEATS = '[data-key-repeat]'

// What the Enter or Space now held went down on, and when a key event of it was last heard. A click a
// key makes comes with its key event, so a press older than STRAY_MS made no click of now: one whose
// key-up never reached the page (an input method or a system sheet took it) stops counting then, and
// does not refuse what an assistive technology presses later (a click with no key and no pointer).
// What is left, and known: for that one second after a key-up that never came, such a press on a sheet's
// item is still refused (it looks like the lost key's own click). The second press, or a wait, is taken.
const STRAY_MS = 1000
let pressOn: EventTarget | null = null, pressAt = 0
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    pressAt = performance.now()
    if (!e.repeat) return void (pressOn = e.target)
    if (!(e.target instanceof Element) || e.target.closest(FIELD) || e.target.closest(REPEATS)) return
    const control = e.target.closest(CONTROL)
    if (!control || (e.key === ' ' && control.matches(LINK))) return
    e.preventDefault()
    e.stopPropagation()
  }, true)
  // After the click a Space sends as it comes up.
  window.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') { pressAt = performance.now(); window.setTimeout(() => (pressOn = null), 0) } }, true)
  window.addEventListener('blur', () => (pressOn = null))
}

/** For onKeyDown of what holds a form: a repeated Enter in a field of one line sends nothing (a text of several lines keeps its new lines, and every field its spaces). */
export function pressOnce(e: ReactKeyboardEvent | KeyboardEvent) {
  if (!e.repeat || !(e.target instanceof Element)) return
  if (e.key === 'Enter' ? !e.target.closest(LINES) : e.key === ' ' && !e.target.closest(FIELD)) e.preventDefault()
}

/** In onClick: whether the click is a key's (no pointer made it) whose press began on another control. */
export const strayPress = (e: ReactMouseEvent | MouseEvent) => e.detail === 0 && pressOn !== null && pressOn !== e.currentTarget && performance.now() - pressAt < STRAY_MS

/** A new Enter on a question itself does what it asks, as in Discord: on its card, not on a control in it, and not in the
 *  moment it came up, when the press may still be meant for what stood there before. A held key is no new one. */
export const answersWith = (e: ReactKeyboardEvent, since: number) =>
  e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing && !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) && e.target === e.currentTarget && performance.now() - since >= ANSWER_AFTER
const ANSWER_AFTER = 300

// A question that goes (answered here or elsewhere, taken back, or asked in other words) lets the next one up into its place.
let left = -Infinity
/** In the cleanup of a question's answers, or of its row in a list. */
export const answersLeft = () => { left = performance.now() }
/** In an answer's onClick: whether it may be another question's than the one that stood under the pointer as he pressed. */
export const strayAnswer = (e: ReactMouseEvent) => e.detail > 0 && performance.now() - left < ANSWER_AFTER

/** Runs `then` once no Enter or Space is down: at once, or when it comes up. A field given the focus
 *  under a held key would take its repeats as typing (a held Enter would send the composer). */
export function afterPress(then: () => void) {
  if (pressOn === null || performance.now() - pressAt >= STRAY_MS) return then()
  const up = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    window.removeEventListener('keyup', up, true)
    then()
  }
  window.addEventListener('keyup', up, true)
}

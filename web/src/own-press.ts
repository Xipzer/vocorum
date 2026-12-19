// A key presses what it went down on, once. Two things a held Enter or Space would otherwise do:
// - repeat: a button under a held Enter is clicked again for every repeat the keyboard sends, so one
//   long press armed and then confirmed, or opened a question and then answered it;
// - land elsewhere: the key that opened a menu, a question or a dialog is still down when the focus
//   has moved into it, and what it then reaches is pressed by a key that began on another control.
// `pressOnce` (onKeyDown, on a control or on what holds controls) refuses the first, `strayPress`
// (in onClick) names the second. Typing is left alone: a held Enter in a text box of several lines is
// new lines, and a held Space in any field is spaces.
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'

// What the Enter or Space now held went down on.
let pressOn: EventTarget | null = null
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) pressOn = e.target }, true)
  // After the click a Space sends as it comes up.
  window.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') window.setTimeout(() => (pressOn = null), 0) }, true)
  window.addEventListener('blur', () => (pressOn = null))
}

const LINES = 'textarea, [contenteditable]:not([contenteditable="false"])'
const FIELD = `input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio]), select, ${LINES}`

/** For onKeyDown: a repeated Enter or Space presses nothing (no click, no form sent). */
export function pressOnce(e: ReactKeyboardEvent | KeyboardEvent) {
  if (!e.repeat || !(e.target instanceof Element)) return
  if (e.key === 'Enter' ? !e.target.closest(LINES) : e.key === ' ' && !e.target.closest(FIELD)) e.preventDefault()
}

/** In onClick: whether the click is a key's (no pointer made it) whose press began on another control. */
export const strayPress = (e: ReactMouseEvent | MouseEvent) => e.detail === 0 && pressOn !== null && pressOn !== e.currentTarget

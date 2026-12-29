// Shift with a press of the mouse carries the selection on from where the caret last was to the pointer. In a text he reads
// that is what he wants. A right click with Shift (to delete a message at once, as on Discord) and a Shift press on a control
// are for something else, and lit up half the chat with its box. The browser asks first (`selectstart`): refused there, the
// press, its focus and its menu are as they were, and so is a selection he made himself.
// Firefox opens its own menu for Shift and a right click and tells the page nothing of it: there Shift counts at the row.
import { isMac } from './shortcut-keys.ts'

/** What can be pressed. */
export const CONTROL = 'button, a[href], summary, select, label, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="option"], [role^="menuitem"], [role="treeitem"]'
let stray = false

export function installStraySelection() {
  window.addEventListener('mousedown', (e) => {
    const forMenu = e.button === 2 || (e.button === 0 && e.ctrlKey && isMac)
    stray = e.shiftKey && (forMenu || (e.target instanceof Element && Boolean(e.target.closest(CONTROL))))
  }, true)
  window.addEventListener('mouseup', () => { stray = false }, true)
  // A menu of the system can take the release.
  window.addEventListener('keydown', () => { stray = false }, true)
  document.addEventListener('selectstart', (e) => { if (stray) e.preventDefault() }, true)
}

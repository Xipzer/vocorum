// The ways out of the page that every device takes: a press on a link that is made for it. window.open opens nothing in
// the iPhone and iPad app, whose web view makes no window, and says nothing. Call these only from what he pressed.
import { iosApp } from './native.ts'

const LEAVES = /^(https?|mailto):$/

function press(href: string, target: string) {
  const link = document.createElement('a')
  link.href = href
  link.target = target
  link.rel = 'noopener noreferrer'
  link.click()
}

/** Opens a full web or mail address where links open: the browser or the mail program. False: it is neither, and nothing opened. */
export function openOutside(address: string): boolean {
  const url = URL.canParse(address) ? new URL(address) : null
  if (!url || !LEAVES.test(url.protocol)) return false
  // The iPhone and iPad app hands on whatever would leave its page, and the page stays. A new window it takes only in
  // the moment of the press, which has passed when the hub had to be asked for the address first (Discord's sign-in).
  press(url.href, iosApp() ? '' : '_blank')
  return true
}

/** Hands a file of the hub to the computer's app, which saves it in Downloads and shows it there. It takes a new window
 *  to that address for this, and no `download` link: on a Mac that is refused without a word. */
export const handToApp = (path: string) => press(path, '_blank')

// A right click where Vocorum has no menu of its own opened the web view's: Back, Reload, Save as, Print. An app shows none
// there. It stays where it has something to give: what he types in (spelling, Paste), what he has marked, a link outside.
import { editable } from './message-box.ts'
import { native } from './native.ts'

function gives(at: EventTarget | null) {
  if (!(at instanceof Element)) return false
  if (at instanceof HTMLInputElement) return at.selectionStart !== null || /^(email|number)$/.test(at.type)
  if (editable(at)) return !(at instanceof HTMLSelectElement)
  if (at.closest('a[href^="http"], a[href^="mailto:"]')) return true
  const marked = getSelection()
  return marked?.type === 'Range' && marked.containsNode(at, true)
}

export function installAppMenu() {
  if (native) window.addEventListener('contextmenu', (e) => { if (!gives(e.target)) e.preventDefault() })
}

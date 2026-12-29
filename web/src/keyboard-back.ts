// A page that ends for another one (a new build, fresh.ts) takes the keyboard with it: the next one opens with nothing in use.
// Letters then go to the message box all the same, but at the end of its draft, also those he was writing in a search or an edit.
// So the box that had the keyboard has it in the next page too, with its caret and the words he had marked: the message box, the
// search over the list of chats, and a message he was editing, which is opened again for it (its words are kept, writes.ts).
//
// Not once he does something else first, and never where a box in use brings a keyboard over the screen.
import { beforeMove } from './fresh.ts'
import { layerOpen } from './layers.ts'
import { focusBox, lendBox, lentBox, messageBox, typeAtCaret } from './message-box.ts'
import { handheld } from './viewport.ts'
import { fits } from './window-fits.ts'

const KEPT = 'keyboard:had', SEARCH = '.sidebar .search input', EDIT = '.edit-box textarea'
// How often it is looked whether the box is there, and how long. A draft that is not the one he left is waited for a moment.
const LOOK = 50, LIMIT = 10_000, DRAFT = 1_000

type Had = {
  /** The chat it was in. */
  url: string
  box: 'message' | 'search' | 'edit'
  /** The message he was editing. */
  edits?: string
  /** What stood in the search. The others keep their own words. */
  words?: string
  long: number
  from: number
  to: number
  way: HTMLTextAreaElement['selectionDirection']
  lent: boolean
}

function had(): Had | null {
  const box = document.activeElement
  if (handheld || fits('(pointer: coarse)') || !(box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement)) return null
  // A thread beside its channel does not open again with the page.
  if (box.closest('.chat.split')) return null
  const edits = box.matches(EDIT) ? box.closest('[id^="m-"]')?.id.slice(2) : undefined
  const is = edits ? 'edit' : box.matches(SEARCH) ? 'search' : box === messageBox() ? 'message' : null
  return is && {
    url: location.hash, box: is, edits, ...(is === 'search' && { words: box.value }), long: box.value.length,
    from: box.selectionStart ?? 0, to: box.selectionEnd ?? 0, way: box.selectionDirection ?? 'none', lent: lentBox(box),
  }
}

function taken(): Had | null {
  try {
    const kept = sessionStorage.getItem(KEPT)
    sessionStorage.removeItem(KEPT)
    return JSON.parse(kept ?? 'null') as Had | null
  } catch { return null }
}

// Read as the page begins: one he loads anew himself later finds nothing.
let owed = typeof sessionStorage === 'undefined' ? null : taken()
// A press is his choice of another place, also one before anything of the app is there.
if (owed) window.addEventListener('pointerdown', () => { owed = null }, { capture: true, once: true })
beforeMove(() => {
  // A page that ends before it has given the keyboard back still owes it.
  const now = document.activeElement === document.body ? owed : had()
  if (now) sessionStorage.setItem(KEPT, JSON.stringify(now))
  // Nor is there anything left of a page that was to end and stayed.
  else sessionStorage.removeItem(KEPT)
})

/** Gives it back once the box is there. `edit` opens the editor of a message that is drawn. Returns what ends it. */
export function keyboardBack(edit: (id: string) => void) {
  const at = owed
  if (!at) return () => {}
  const begun = performance.now(), over = new AbortController()
  const end = () => { if (owed === at) owed = null; over.abort(); window.clearInterval(looks) }
  const find = () => at.box === 'message' ? messageBox() : document.querySelector<HTMLTextAreaElement | HTMLInputElement>(at.box === 'search' ? SEARCH : `#m-${at.edits} ${EDIT}`)
  const give = () => {
    const passed = performance.now() - begun
    if (owed !== at || location.hash !== at.url || passed > LIMIT) return end()
    if (layerOpen()) return
    const box = find(), on = document.activeElement
    // An edit takes the keyboard itself as it opens. Anything else that has it is his choice.
    if (on !== document.body && on !== box) return end()
    if (!box && at.edits) edit(at.edits)
    if (!box || box.disabled) return
    if (at.words && !box.value) {
      box.focus({ preventScroll: true })
      // The list is drawn for them first, which puts the caret behind them: his place in them at the next look.
      return typeAtCaret(box, at.words)
    }
    if (box.value.length !== at.long && passed < DRAFT) return
    if (box instanceof HTMLTextAreaElement && at.box === 'message') { if (at.lent) lendBox(box); else focusBox(box) } else box.focus({ preventScroll: true })
    if (box.value.length === at.long) box.setSelectionRange(at.from, at.to, at.way ?? undefined)
    end()
  }
  const looks = window.setInterval(give, LOOK)
  // A key pressed before the next look is for that box already.
  window.addEventListener('keydown', give, { capture: true, signal: over.signal })
  give()
  return () => { over.abort(); window.clearInterval(looks) }
}

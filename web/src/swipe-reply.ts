// Swipe to reply, as Discord's iPhone app (Xipz, 19 Dec 00:26): a finger drawn right to left on a
// message row moves the row with it and uncovers a reply arrow at its end; past the catch point a
// light haptic, the arrow fills; on the lift the row springs back, and when it was past the point
// the message box becomes a reply to that message (its bar shown, the box focused). One path for
// every message row of a list: the list hears the touch (Chat.tsx), never each row.
//
// It is the touch's only when it is plainly sideways and leftward. Up and down stay the list's
// scroll; a press held still stays the hold's (the message menu); a selection, a field, a player,
// anything that still scrolls that way (wide code, a table) or keeps its own gestures ([data-swipe=off])
// keeps the touch; rightward is Back's (the left edge, App.tsx), never this one's.

import { followSwipe, scrollsAcross } from './gesture.ts'
import { solidPath } from './icons.tsx'
import { moved } from './motion.ts'
import { listen } from './perf.ts'

/** How far the row must travel for the lift to reply (Discord's catch point, in px). */
export const REPLY_AT = 64
/** How far it can go: past the catch point it gives like rubber up to this. */
const REPLY_MAX = 96

const SKIP = 'input, textarea, select, [contenteditable=true], video, audio, .sheet-layer, .lightbox, .overlay, [data-swipe="off"], [data-drag-handle]'

// Past the catch point the row gives less the further it is pulled.
const GIVE = REPLY_MAX - REPLY_AT
const rubber = (x: number) => x <= REPLY_AT ? x : REPLY_AT + ((x - REPLY_AT) * GIVE) / (x - REPLY_AT + GIVE)
/** How far a finger has come for a row that stands `dx` over. */
const drawnBy = (dx: number) => dx <= REPLY_AT ? dx : REPLY_AT + ((dx - REPLY_AT) * GIVE) / Math.max(1, REPLY_MAX - dx)

/** Hears swipes to reply on the message rows (`.message[data-reply]`) of `list`. `reply` is given
 *  the message's id. Returns what stops hearing them. */
export function swipeToReply(list: HTMLElement, reply: (id: string) => void): () => void {
  return listen(list, 'touchstart', (e: TouchEvent) => {
    if (e.touches.length !== 1 || !(e.target instanceof Element)) return
    const row = e.target.closest<HTMLElement>('.message[data-reply]')
    if (!row || !list.contains(row) || e.target.closest(SKIP) || scrollsAcross(e.target, -1, row)) return
    if (!window.getSelection()?.isCollapsed) return
    const first = e.touches[0]!
    // The left edge is Back's, wherever it goes.
    if (first.clientX < 24) return
    const id = row.dataset['reply']!
    const arrow = () => row.querySelector<HTMLElement>(':scope > .reply-swipe')
    const draw = (x: number) => {
      row.style.setProperty('--reply-dx', `${-x}px`)
      row.style.setProperty('--reply-on', String(Math.min(1, x / REPLY_AT)))
    }
    followSwipe(e, {
      way: -1,
      past: REPLY_AT,
      flick: false,
      take() {
        // Caught on its way back, it is the finger's from where it is.
        const at = row.hasAttribute('data-reply-return') ? Math.max(0, -parseFloat(getComputedStyle(row).translate) || 0) : 0
        delete row.dataset['replyReturn']
        row.dataset['replySwipe'] = ''
        if (!arrow()) {
          const a = document.createElement('span')
          a.className = 'reply-swipe'
          a.setAttribute('aria-hidden', 'true')
          a.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="${solidPath('reply')}" fill="currentColor" fill-rule="evenodd"/></svg>`
          row.append(a)
        }
        return drawnBy(at)
      },
      move(along, past) {
        draw(rubber(along))
        row.toggleAttribute('data-reply-armed', past)
      },
      end(_along, _velocity, goes, lifted) {
        // Springs back from where it was let go, its arrow with it (the stylesheet's transition), then is the row again.
        delete row.dataset['replySwipe']
        row.removeAttribute('data-reply-armed')
        row.dataset['replyReturn'] = ''
        draw(0)
        const tidy = () => {
          if (row.hasAttribute('data-reply-swipe')) return
          delete row.dataset['replyReturn']
          arrow()?.remove()
          row.style.removeProperty('--reply-dx')
          row.style.removeProperty('--reply-on')
        }
        void moved(row, (a) => 'transitionProperty' in a).then(tidy)
        if (goes && lifted) reply(id)
      },
    })
  }, { passive: true })
}

// Swipe to reply, as Discord's iPhone app (Xipz, 19 Dec 00:26): a finger drawn right to left on a
// message row moves the row with it and uncovers a reply arrow at its end; past the catch point a
// light haptic, the arrow fills; on the lift the row springs back, and when it was past the point
// the message box becomes a reply to that message (its bar shown, the box focused). One path for
// every message row of a list: the list hears the touch (Chat.tsx), never each row.
//
// It is the touch's only when it is plainly sideways and leftward. Up and down stay the list's
// scroll; a press held still stays the hold's (the message menu); a selection, a field, a player,
// anything that scrolls sideways (code, a table) or keeps its own gestures ([data-swipe=off]) keeps
// the touch; rightward is Back's (the left edge, App.tsx), never this one's.

import { followTouch, gesture, SLOP } from './gesture.ts'
import { haptic, prepareHaptic } from './haptics.ts'
import { solidPath } from './icons.tsx'
import { listen } from './perf.ts'

/** How far the row must travel for the lift to reply (Discord's catch point, in px). */
export const REPLY_AT = 64
/** How far it can go: past the catch point it gives like rubber up to this. */
const REPLY_MAX = 96
/** Sideways at least this much more than up or down before it is a swipe. */
const SIDEWAYS = 1.5

const SKIP = 'input, textarea, select, [contenteditable=true], video, audio, pre, .codeblock, table, .sheet-layer, .lightbox, .overlay, [data-swipe="off"], [data-drag-handle]'

const sideways = (el: Element | null, stop: Element) => {
  for (; el && el !== stop; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
  return false
}
// Past the catch point the row gives less the further it is pulled.
const rubber = (x: number) => x <= REPLY_AT ? x : REPLY_AT + ((x - REPLY_AT) * (REPLY_MAX - REPLY_AT)) / (x - REPLY_AT + (REPLY_MAX - REPLY_AT))

/** Hears swipes to reply on the message rows (`.message[data-reply]`) of `list`. `reply` is given
 *  the message's id. Returns what stops hearing them. */
export function swipeToReply(list: HTMLElement, reply: (id: string) => void): () => void {
  return listen(list, 'touchstart', (e: TouchEvent) => {
    if (e.touches.length !== 1 || !(e.target instanceof Element)) return
    const row = e.target.closest<HTMLElement>('.message[data-reply]')
    if (!row || !list.contains(row) || e.target.closest(SKIP) || sideways(e.target, row)) return
    if (!window.getSelection()?.isCollapsed) return
    const first = e.touches[0]!
    // The left edge is Back's, wherever it goes.
    if (first.clientX < 24) return
    const id = row.dataset['reply']!
    let swiping = false, past = false, dx = 0
    const arrow = () => row.querySelector<HTMLElement>(':scope > .reply-swipe')
    const draw = (x: number) => {
      row.style.setProperty('--reply-dx', `${-x}px`)
      row.style.setProperty('--reply-on', String(Math.min(1, x / REPLY_AT)))
    }
    const stop = followTouch(e, {
      move(m) {
        const t = m.touches[0]
        if (!t) return
        const x = first.clientX - t.clientX, y = t.clientY - first.clientY
        if (!swiping) {
          if (Math.hypot(x, y) < SLOP) return
          // Up or down, rightward, or a hold that already took the touch: not ours.
          if (x <= 0 || Math.abs(x) < SIDEWAYS * Math.abs(y) || gesture() === 'press' || gesture() === 'layer') return stop()
          swiping = true
          prepareHaptic('light')
          row.dataset['replySwipe'] = ''
          if (!arrow()) {
            const a = document.createElement('span')
            a.className = 'reply-swipe'
            a.setAttribute('aria-hidden', 'true')
            a.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="${solidPath('reply')}" fill="currentColor" fill-rule="evenodd"/></svg>`
            row.append(a)
          }
        }
        if (m.cancelable) m.preventDefault()
        dx = rubber(Math.max(0, x))
        draw(dx)
        const now = dx >= REPLY_AT
        if (now !== past) {
          past = now
          row.toggleAttribute('data-reply-armed', past)
          if (past) haptic('light')
        }
      },
      end(u) {
        if (!swiping) return
        const lifted = 'type' in u && u.type === 'touchend'
        // Springs back from where it was let go (the stylesheet's transition), then is the row again.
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
        window.setTimeout(tidy, 260)
        // The click a lift would make is not a tap on the row.
        const swallow = (c: Event) => { c.preventDefault(); c.stopPropagation() }
        window.addEventListener('click', swallow, { capture: true, once: true })
        window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 400)
        if (lifted && past) reply(id)
      },
    })
  }, { passive: true })
}

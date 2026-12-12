// Who places the message list. One state, so the parts that scroll it (keeping a reader at the
// newest message, holding the view while history loads, the paging glide, a jump) cannot disagree:
//   'end'   the list: the reader is at the newest message and is kept there
//   'free'  the reader: they are somewhere else, and only they move the view
//   glide   a glide under way (paging keys, Jump to present), to the end or to a place
import { SLOP } from './gesture.ts'
import { glide, type Glide } from './text.ts'

export type Follow = 'end' | 'free' | { glide: 'end' | 'place' }

// How far the list is from its end, and how close counts as being there.
export const fromEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop
export const isEnd = (el: HTMLElement) => fromEnd(el) <= 3
// A wheel, a key or a finger let go of moves the list for a moment after its event (a wheel's
// smooth step, a fling's momentum); each scroll of that run carries it on by as much.
const MOMENT = 200

export class Following {
  state: Follow = 'end'
  // Where the list last put or saw the view. A scroll event can come after the pane changed
  // again (the list's own catch-up, or the browser fitting the position to a shorter list,
  // then the typing line taking room): only a move up from here is the reader leaving the end.
  private at = 0
  // The view was given to the reader while still at the end (a jump about to scroll away from
  // it). That scroll's first events find it within the end's few px: they are not an arrival there.
  private leaving = false
  private motion: Glide = { frame: 0, to: 0 }
  // His own hand on the list: a finger or a mouse button held on it, and until when a wheel, a key,
  // a status bar tap or a finger just let go of still moves it.
  private held = false
  private his = 0
  // A finger that went down on the list itself: where, where it is now, and the touchmove that
  // set it moving. Its drag sends the keyboard down once (Chat.tsx), as Discord's on-drag dismissal
  // does: on its first scroll of the list, or, where the list cannot go its way (at an end), once
  // it has moved past the slop up or down. A finger that has not moved is a tap, whatever the list
  // does under it; one that moves sideways (a swipe back, to the members) is not a drag of the list.
  private finger: { x: number; y: number; dx: number; dy: number; moved?: { timeStamp: number }; done?: true } | null = null
  // The list's size and its content's when it last looked. A scroll event without his hand behind
  // it, after either changed, is the page's layout (the box fitting itself, a line appearing, the
  // keyboard): it never detaches. One with nothing changed came from no layout: assistive
  // technology or a script moving the view for him, which is his.
  private size = { pane: 0, content: 0 }
  private look(el: HTMLElement) {
    this.size = { pane: el.clientHeight, content: el.scrollHeight }
  }

  hold(down: boolean, finger?: { clientX: number; clientY: number }) {
    this.held = down
    this.finger = down && finger ? { x: finger.clientX, y: finger.clientY, dx: 0, dy: 0 } : null
    this.nudge()
  }
  /** A move of the finger held on the list. Returns the drag's first move when the list cannot
   *  scroll the way the finger goes and it has gone past the slop, mostly up or down. */
  moved(el: HTMLElement, e: { timeStamp: number; touches: ArrayLike<{ clientX: number; clientY: number }> }) {
    const f = this.finger, t = e.touches[0]
    if (!f || f.done || !t) return undefined
    f.moved ??= e
    f.dx = t.clientX - f.x
    f.dy = t.clientY - f.y
    if (Math.abs(f.dy) <= SLOP || !this.upright()) return undefined
    // Up the screen shows newer messages, of which there are none at the end; down shows older, none at the top.
    if (f.dy < 0 ? fromEnd(el) >= 1 : el.scrollTop > 0) return undefined
    f.done = true
    return f.moved
  }
  private upright = () => Boolean(this.finger && Math.abs(this.finger.dy) > Math.abs(this.finger.dx))
  nudge() {
    this.his = performance.now() + MOMENT
  }

  // Every scroll the list makes itself goes through here.
  scroll = (el: HTMLElement, top: number) => {
    el.scrollTop = top
    this.at = el.scrollTop
    this.look(el)
  }

  // The view is the reader's or the list's by where it is now, or as the caller knows it to be.
  settle(el: HTMLElement, state: 'end' | 'free' = isEnd(el) ? 'end' : 'free') {
    this.state = state
    this.at = el.scrollTop
    this.look(el)
    this.leaving = state === 'free' && isEnd(el)
  }

  // No longer kept at the end: he asked for older history, a gap opened or is being loaded,
  // a jump is on its way. A glide goes on.
  release() {
    if (this.state === 'end') this.state = 'free'
  }

  // A reader at the end stays there, through new messages and changes of size.
  keep(el: HTMLElement) {
    if (this.state !== 'end') return
    if (fromEnd(el) > 1) el.scrollTop = el.scrollHeight
    this.at = el.scrollTop
    this.look(el)
  }

  // A scroll event. Away from the end, or on a glide to it, finding the list at the end makes
  // it the list's to keep (the glide's last frames only close the px that are left). At the
  // end, only his own move up gives it to him; any other move is layout, and the end is kept.
  // A glide to a place is nobody's until it ends. Returns the touchmove that began his finger's
  // drag, on the first scroll that drag makes.
  scrolled(el: HTMLElement) {
    // Only a scroll with nothing laid out anew is the drag's: the page changing under a finger
    // that is down (the box fitting itself, the keyboard) scrolls the list without the finger.
    const laid = el.clientHeight !== this.size.pane || el.scrollHeight !== this.size.content
    const f = this.finger
    const drag = f && !f.done && !laid && el.scrollTop !== this.at && this.upright() ? f.moved : undefined
    if (drag) f!.done = true
    const hand = this.held || performance.now() < this.his
    if (hand) this.nudge()
    const his = hand || !laid
    if (this.state === 'end') {
      if (his && el.scrollTop < this.at && !isEnd(el)) this.state = 'free'
      else if (!his) this.keep(el)
    } else if ((this.state === 'free' || this.state.glide === 'end') && isEnd(el) && !(this.leaving && el.scrollTop <= this.at)) this.state = 'end'
    if (!isEnd(el) || this.state === 'end') this.leaving = false
    this.at = el.scrollTop
    this.look(el)
    return drag
  }

  // Discord's 580 ms glide, to the end as it is on each frame or to a fixed place. It ends at
  // the end or free by where it was going, not by a later scroll event.
  glide(el: HTMLElement, to: 'end' | number) {
    const end = to === 'end'
    this.leaving = false
    if (end && isEnd(el)) this.settle(el, 'end')
    else this.state = { glide: end ? 'end' : 'place' }
    glide(el, end ? () => el.scrollHeight - el.clientHeight : () => to, this.motion, () => this.settle(el, end ? 'end' : undefined), (top) => this.scroll(el, top))
  }

  // Where a glide under way is heading, else where the list is: the next paging step starts there.
  heading(el: HTMLElement) {
    return this.motion.frame ? this.motion.to : el.scrollTop
  }

  // Input stops a glide, and the view is by where that left it.
  stop(el: HTMLElement | null) {
    cancelAnimationFrame(this.motion.frame)
    this.motion.frame = 0
    if (el && typeof this.state === 'object') this.settle(el)
  }
}

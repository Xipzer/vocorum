// Who places the message list. One state, so the parts that scroll it (keeping a reader at the
// newest message, holding the view while history loads, the paging glide, a jump) cannot disagree:
//   'end'   the list: the reader is at the newest message and is kept there
//   'free'  the reader: they are somewhere else, and only they move the view
//   glide   a glide under way (paging keys, Jump to present), to the end or to a place
import { glide, type Glide } from './text.ts'

export type Follow = 'end' | 'free' | { glide: 'end' | 'place' }

// How far the list is from its end, and how close counts as being there.
export const fromEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop
export const isEnd = (el: HTMLElement) => fromEnd(el) <= 3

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

  // Every scroll the list makes itself goes through here.
  scroll = (el: HTMLElement, top: number) => {
    el.scrollTop = top
    this.at = el.scrollTop
  }

  // The view is the reader's or the list's by where it is now, or as the caller knows it to be.
  settle(el: HTMLElement, state: 'end' | 'free' = isEnd(el) ? 'end' : 'free') {
    this.state = state
    this.at = el.scrollTop
    this.leaving = state === 'free' && isEnd(el)
  }

  // No longer kept at the end: older history was asked for, a gap opened or is being loaded,
  // a jump is on its way. A glide goes on.
  release() {
    if (this.state === 'end') this.state = 'free'
  }

  // A reader at the end stays there, through new messages and changes of size.
  keep(el: HTMLElement) {
    if (this.state !== 'end') return
    if (fromEnd(el) > 1) el.scrollTop = el.scrollHeight
    this.at = el.scrollTop
  }

  // A scroll event. Away from the end, or on a glide to it, finding the list at the end makes
  // it the list's to keep (the glide's last frames only close the px that are left). At the
  // end, only a move up gives it to the reader. A glide to a place is nobody's until it ends.
  scrolled(el: HTMLElement) {
    if (this.state === 'end') {
      if (el.scrollTop < this.at && !isEnd(el)) this.state = 'free'
    } else if ((this.state === 'free' || this.state.glide === 'end') && isEnd(el) && !(this.leaving && el.scrollTop <= this.at)) this.state = 'end'
    if (!isEnd(el) || this.state === 'end') this.leaving = false
    this.at = el.scrollTop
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

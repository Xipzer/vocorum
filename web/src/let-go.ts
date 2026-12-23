/** A player that goes off the page gives up its file first. WebKit keeps one with preload="none" that was never played,
 *  and with it all the rows around it, for as long as the app is open. */
export function letGo(player: HTMLMediaElement) {
  if (!player.hasAttribute('src')) return
  player.removeAttribute('src')
  player.load()
}

/** WebKit keeps what an animation moved for as long as the app is open, once a script has had that animation in hand
 *  (animate(), or getAnimations() for one of the stylesheet's): a chat that slid in stayed in memory with all its rows
 *  after he had left it, cancelled or not. Only an animation without its effect lets go. So each one a script gets is
 *  noted here, and gives up its effect once what it moved is off the page. On the page nothing is touched. */
export function letGoMoved() {
  // Held weakly: where a browser lets an animation go by itself, this does not keep it.
  const had = new Set<WeakRef<Animation>>(), known = new WeakSet<Animation>()
  let due = 0, again = false
  const look = () => {
    due = again ? window.setTimeout(look, 1000) : 0
    again = false
    for (const ref of had) {
      const a = ref.deref(), by = a?.effect as KeyframeEffect | null | undefined
      if (by?.target?.isConnected) continue
      if (a && by) a.effect = null
      had.delete(ref)
    }
  }
  // Looked over a second or two after a script last asked, when what it moved away is gone: no clock of its own, so at most what moved last is still held.
  const note = <T extends Animation | Animation[]>(got: T): T => {
    for (const a of Array.isArray(got) ? got : [got]) if (!known.has(a)) { known.add(a); had.add(new WeakRef(a)) }
    if (due) again = true
    else if (had.size) due = window.setTimeout(look, 1000)
    return got
  }
  const { animate, getAnimations } = Element.prototype
  Element.prototype.animate = function (...a) { return note(animate.apply(this, a)) }
  Element.prototype.getAnimations = function (...a) { return note(getAnimations.apply(this, a)) }
  for (const root of [Document.prototype, ShadowRoot.prototype]) {
    const all = root.getAnimations
    root.getAnimations = function () { return note(all.call(this)) }
  }
}

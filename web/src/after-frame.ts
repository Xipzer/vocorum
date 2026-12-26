/** After the next frame is drawn: a frame's callbacks run before it is drawn, a task queued from them after. For what holds
 *  the page's own thread, as iOS does while it opens the microphone or starts the sound: the press shows first.
 *  A hidden page draws no frames and does not wait. The limit is for one that shows and draws none all the same: it is
 *  far over a slow press's own work, which it counts too. */
export const afterFrame = () => new Promise<void>((resolve) => {
  const go = () => { clearTimeout(late); resolve() }
  const late = setTimeout(go, document.hidden ? 0 : 500)
  requestAnimationFrame(() => setTimeout(go, 0))
})

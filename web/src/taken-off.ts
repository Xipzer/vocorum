// Two rules for whatever is laid or pushed over the app and goes again: a page of Settings, a sheet, a panel, a dialog.
// It goes from where it stands (`goesFromHere`), and once a move has taken it off the screen it keeps its last frame until it
// is out of the page (`takenOff`). Without them it stood there whole once more for a frame or two: as it set off, where it was
// still on its way in, or at the end, where its move let go of it before the app had drawn itself without it.

const DRAWN = ['transform', 'translate', 'scale', 'opacity', 'filter'] as const

/** `go` sets something on its way out. The stylesheet has it set off from its place; what is not there yet, or on its way back
 *  from a finger, goes from where he sees it. */
export function goesFromHere(go: () => void) {
  const under = document.getAnimations().flatMap((run) => {
    const effect = run.effect as KeyframeEffect, { target, pseudoElement } = effect
    if (!target || run.playState === 'finished' || !Number.isFinite(effect.getComputedTiming().endTime)) return []
    const frames = effect.getKeyframes(), moved = DRAWN.filter((name) => frames.some((k) => name in k)), at = getComputedStyle(target, pseudoElement)
    return moved.length ? [{ run, effect, target, pseudoElement, frames, script: !('animationName' in run || 'transitionProperty' in run), replaced: false, at: Object.fromEntries(moved.map((name) => [name, at[name]])) }] : []
  })
  // A script's run lies over the stylesheet's own, which under one is not even begun (Chromium): set aside for as long as `go` takes.
  const scripts = under.filter((u) => u.script)
  for (const { effect } of scripts) effect.setKeyframes([])
  for (const { target, pseudoElement } of scripts) void getComputedStyle(target, pseudoElement).transform
  go()
  if (!under.length) return
  for (const run of document.getAnimations()) {
    const effect = run.effect as KeyframeEffect, was = under.filter((u) => u.target === effect.target && u.pseudoElement === effect.pseudoElement)
    if (!was.length || was.some((u) => u.run === run)) continue
    const [first, ...rest] = effect.getKeyframes()
    effect.setKeyframes([Object.assign({}, first, ...was.map((u) => u.at)) as Keyframe, ...(rest as Keyframe[])])
    for (const u of was) u.replaced = true
  }
  for (const { run, effect, frames, replaced } of scripts) if (replaced) run.cancel(); else effect.setKeyframes(frames as Keyframe[])
}

/** So much time the app has for it. What is still there was refused (a question first, a step back that came to nothing). */
const LAST = 1000

/** It is off the screen, and the app knows: it hears of it as the move ends, and draws itself without it in a task of its own,
 *  a frame later, many on a busy phone, or only once the history has answered a step back. What is not `out` of the page after a
 *  second stays, and `stays` brings it back, in one move. `gone`: it is out, and what the move held of the rest is let go. */
export function takenOff(out: () => boolean, stays: () => void, gone?: () => void) {
  let left = LAST, last = performance.now()
  const look = (now: number) => {
    if (out()) return gone?.()
    // Only the time in which he saw frames: a page that is busy with it, or not seen, has not had its second.
    left -= Math.min(now - last, 50)
    last = now
    if (left > 0) requestAnimationFrame(look)
    else stays()
  }
  look(last)
}

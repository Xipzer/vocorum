// The parts of the app that only a press opens: a panel, a window, a page of the settings. A start reads and runs the whole program
// before it draws anything, so these are files of their own (all of them in parts.ts). They come once the first picture stands, one
// after another, and so are there long before the press. One that is pressed sooner comes at once, and draws nothing until then.
//
// What the rest needs of such a part (a count, a small function, who opens it) stands in a file beside it: a single import of the
// part itself, other than of its types, puts all of it back into every start (tests/start-size.test.ts).

import { useLayoutEffect, useState, type FunctionComponent, type ReactNode } from 'react'
import { busy } from './busy.ts'
import { moveTo, onceMounted, otherScreens, wordsGo } from './fresh.ts'
import { onBack } from './hub-away.ts'
import { native } from './native.ts'
import { whenStill } from './nav-slide.ts'
import { store } from './store.ts'

type Part = { there: () => boolean; ask: () => Promise<void>; first?: () => boolean }
const parts: Part[] = []
/** One that did not come (the hub is away) is asked for again after so long, while somebody waits for it. */
const AGAIN_MS = 2000
// A hub with another build has this page's parts no more, and WebKit asks for a file that did not come once never again: there only
// a new page has it. Not under a call or an upload, not over words in a field, and not over and over.
const ANEW = 'parts:anew', ANEW_MS = 60_000
async function anew() {
  if (native || busy.size || wordsGo() || Date.now() - Number(sessionStorage.getItem(ANEW)) < ANEW_MS) return
  const screens = await otherScreens()
  if (screens === undefined) return
  sessionStorage.setItem(ANEW, String(Date.now()))
  await moveTo(screens ?? '')
}
/** The first picture waits no longer than this for a part that stands in it. */
const FIRST_MS = 2000

/** `first`: whether this start opens on it, so that the first picture has it already (onceThere). */
export function later<P extends object>(take: () => Promise<FunctionComponent<P>>, first?: () => boolean): (props: P) => ReactNode {
  let View: FunctionComponent<P> | undefined, asked: Promise<void> | undefined
  const there = () => View !== undefined
  const ask = () => (asked ??= take().then((view) => void (View = view), (error: unknown) => { asked = undefined; throw error }))
  parts.push({ there, ask, first })
  return function Later(props: P) {
    const [, draw] = useState(there)
    useLayoutEffect(() => {
      if (there()) return draw(true)
      let gone = false, timer = 0, tries = 0
      const come = () => void ask().then(() => gone || draw(true), () => {
        if (gone) return
        timer = window.setTimeout(come, AGAIN_MS)
        if (++tries > 1) void anew().catch(() => {})
      })
      come()
      return () => { gone = true; clearTimeout(timer) }
    }, [])
    return View ? <View {...props} /> : null
  }
}

/** Draws the app, at once or as soon as the parts it opens on are there. */
export function onceThere(draw: () => void) {
  const needed = parts.filter((part) => part.first?.())
  if (!needed.length) return draw()
  let drawn = false
  const now = () => { if (!drawn) { drawn = true; draw() } }
  void Promise.allSettled(needed.map((part) => part.ask())).then(now)
  setTimeout(now, FIRST_MS)
}

// Not into a move or a glide, and what is asked of the page goes first.
const idle = () => new Promise<void>((done) => void whenStill(() => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => done(), { timeout: 1000 }) : setTimeout(done, 30)), true))
async function bring() {
  for (const part of parts) {
    if (part.there()) continue
    await idle()
    // Without an answer the rest would find none either: they go on once there is one, or each comes as it is pressed.
    await part.ask().catch(() => hubBack().then(part.ask)).catch(() => {})
  }
}
const hubBack = () => new Promise<void>((done) => { const off = onBack(() => { off(); done() }) })
/** Not before there is something to press: a page that waits for its hub has the first picture still before it. */
const stands = () => new Promise<void>((done) => {
  if (store.data.state) return done()
  const off = store.subscribe(() => { if (store.data.state) { off(); done() } })
})
export const bringParts = () => onceMounted(() => void stands().then(bring))

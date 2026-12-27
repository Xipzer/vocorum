// What the connection's pill says (App.tsx OfflineNotice) is one word, and its colour, its words and every motion in it follow
// from that (styles/53-offline-skeleton-gaps.css). Away: it waits, quietly. Failed: red, and it flashes with each try that did
// not get through. Back, after that only: green goes out from its middle, and it says "Connected" for as long as one word takes
// to read. Then it is gone. From one to the next there are transitions only, so whatever comes in the middle of one goes on
// from what is on the screen.

import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { motionAt, moved, reducedMotion } from './motion.ts'

/** `gone`: it leaves, or has left, with what it said last. `again`: the line went while "Connected" was still there. `turned`: it
 *  shows that he is back. In the frame in which the page takes that it has most to do, so the pill turns in the one after. */
type Said = { says: 'away' | 'failed' | 'back'; gone: boolean; again: boolean; turned: boolean }

/** How long "Connected" stands once the green is through, and where nothing moves, which is when he first sees it. */
const READ_MS = { moved: 700, still: 1200 }
/** A flash says "tried, no". Not again within this, or it would blink. */
const FLASH_REST_MS = 3000

/** `away`: there is something to say of the line, `calm`: without alarm. `unsure`: that is not known yet, and red that
 *  stands there stays until it is. `elsewhere`: that is said where he looks already. */
export function useConnectionSays({ away, calm, unsure, online, elsewhere }: { away: boolean; calm: boolean; unsure: boolean; online: boolean; elsewhere: boolean }) {
  const [was, setWas] = useState<Said>({ says: 'away', gone: true, again: false, turned: false })
  // Whether it can still be seen, on its way out too.
  const [drawn, setDrawn] = useState(false)
  // It said that he is back: that he is not is said at once, without the wait that a first loss gets.
  const again = !online && !elsewhere && (was.again || (was.says === 'back' && (!was.gone || drawn)))
  // Red, and the line is back: that comes first, whatever else there is to say yet (how old what he sees is), and the rest once
  // that has left. What is not seen says nothing: he comes back to a pill that is gone.
  const leaves = online && was.says === 'back' && was.gone && drawn
  const now: Said = online && !was.gone && was.says !== 'away' && !document.hidden ? { ...was, says: 'back', again: false }
    : (away && !leaves) || again ? { says: calm || (unsure && (was.gone || was.says === 'away') && !again) ? 'away' : 'failed', gone: false, again, turned: false }
    : { ...was, gone: true, again: false }
  if (now.says !== was.says || now.gone !== was.gone || now.again !== was.again || now.turned !== was.turned) setWas(now)
  const back = now.says === 'back' && !now.gone
  // With what it said: one on its way out, or not come yet, as he is back does not turn green for that.
  const end = () => setWas({ ...was, gone: true, again: false })
  useEffect(() => {
    if (!back) return
    if (!document.querySelector('.offline-notice')) return end()
    let over = false, timer: number | undefined, frame = 0
    if (!now.turned) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setWas({ ...was, turned: true })) })
    // (In every pill there is: the one in a chat is gone with that as he opens another.)
    else void moved(document.body, (a) => (a.effect as KeyframeEffect).target?.matches('.offline-disc') === true).then(() => {
      if (!over) timer = window.setTimeout(end, reducedMotion() ? READ_MS.still : READ_MS.moved)
    })
    const hide = () => { if (document.hidden) end() }
    document.addEventListener('visibilitychange', hide)
    return () => {
      over = true
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [back, now.turned])
  return { ...now, says: now.says === 'back' && !now.turned ? 'failed' : now.says, back, end, setDrawn }
}

/** The red burns for a moment each time the pill comes with it, and with each try that failed (`fails`, their count) while it
 *  stands there. Not before his own has ended (`trying`). */
export function useFlash(red: boolean, gone: boolean, trying: boolean, fails: number) {
  const said = useRef(-1), last = useRef(-Infinity)
  useLayoutEffect(() => {
    if (gone) said.current = -1
    if (!red || trying || said.current === fails) return
    said.current = fails
    if (reducedMotion() || document.hidden || performance.now() - last.current < FLASH_REST_MS) return
    last.current = performance.now()
    for (const el of document.querySelectorAll(':is(.offline-notice, .offline-pill[data-twin]) :is(.offline-heat, .offline-burn)')) {
      el.animate([{ opacity: 0, easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)' }, { opacity: 1, offset: 0.16, easing: 'cubic-bezier(0.3, 0, 0.5, 1)' }, { opacity: 0 }], { duration: motionAt(el, '--move', '--ease-out').ms * 2.5 })
    }
  }, [red, gone, trying, fails])
}

/** For the stylesheet: how wide its new words are, by how much it is too high for them, and which part of its size that is. The
 *  same for each pill there is. */
export function usePillSize(pill: () => HTMLElement | null) {
  const [size, setSize] = useState<CSSProperties>()
  useLayoutEffect(() => {
    const el = pill(), wide = el?.querySelector<HTMLElement>('.offline-new')?.offsetWidth
    if (!el || !wide) return
    const next = { '--new': `${wide}px`, '--y': `${(el.offsetHeight - 32) / 2}px`, '--part-x': wide / el.offsetWidth, '--part-y': 32 / el.offsetHeight, '--ring-x': 1 + 18 / wide } as CSSProperties
    setSize((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
  })
  return size
}

const Tick = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path pathLength="1" d="M4.5 12.8l5 5L19.5 7" /></svg>
// Around it: its shadow, the flash's glow, the light that goes out with the green, and the ring that leaves it as that arrives.
const Around = memo(() => <><i className="offline-shade" /><i className="offline-heat" /><i className="offline-glow" /><i className="offline-ring" /></>)
// Over its words: the light, with the point it began in; then the new words, as wide open as it is far.
const Green = memo(() => <><i className="offline-disc"><i /></i>
  <span className="offline-now" aria-hidden="true"><span><span><span className="offline-new" data-words="Connected"><Tick /></span></span></span></span></>)

/** What is in the pill. Four frames, one for each of its corners, cut it to the size of its new words as they move. */
export function PillBody({ says, gone, told, children }: { says: Said['says']; gone: boolean; /** The one a screen reader hears. */ told: boolean; children: ReactNode }) {
  const quiet = says === 'away'
  return <>
    {!quiet && <Around />}
    <div className="offline-cut"><div className="offline-cut"><div className="offline-cut"><div className="offline-cut"><div className="offline-all">
      <div className="offline-face" {...(says === 'back' && { 'aria-hidden': true, inert: true })}>{!quiet && <i className="offline-burn" />}{children}</div>
      {!quiet && <Green />}
    </div></div></div></div></div>
    {says === 'back' && !gone && told && <span className="visually-hidden">Connected</span>}
  </>
}

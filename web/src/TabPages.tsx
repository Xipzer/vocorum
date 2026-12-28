// The pages under a row of tabs, side by side as Discord's: a finger across them draws the next one in with it, the
// tabs' line along with it, and letting go past the middle, or a throw, turns the page (R167, his own profile).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { followSwipe, scrollsAcross } from './gesture.ts'
import { motionAt, reducedMotion } from './motion.ts'
import { PanelTabs } from './PanelTabs.tsx'
import { listen } from './perf.ts'
import { offTop, roomIn } from './scroller.ts'

export function TabPages<T extends string>({ tabs, value, onChange, label, page }: { tabs: Array<{ id: T; label: ReactNode }>; value: T; onChange: (id: T) => void; label: string; page: (id: T) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  // The page a finger is drawing in, beside the one chosen.
  const [beside, setBeside] = useState<T | null>(null)
  /** To another page with the card scrolled where it was: a shorter page keeps the room that takes. */
  const turn = (id: T) => {
    const el = box.current, card = el?.closest<HTMLElement>('.sheet-scroll, .sheet'), at = card?.scrollTop ?? 0
    flushSync(() => { onChange(id); setBeside(null) })
    if (!el || !card) return
    el.style.height = el.style.minHeight = ''
    if (card.scrollTop >= at) return
    // More than enough, then less what is over: a card that does not scroll says nothing of how much it lacks.
    const ample = at + card.clientHeight
    el.style.minHeight = `${ample}px`
    el.style.minHeight = `${ample - (card.scrollHeight - ample)}px`
    card.scrollTop = at
  }
  const now = useRef({ tabs, value, turn })
  now.current = { tabs, value, turn }
  useEffect(() => {
    const el = box.current!, strip = el.previousElementSibling as HTMLElement, track = el.firstElementChild as HTMLElement
    const card = el.closest<HTMLElement>('.sheet-scroll, .sheet') ?? el
    let letGo: Array<(settle: boolean) => void> = []
    // What ends the way to rest at once, for a finger that comes down during it.
    let rest: (() => void) | null = null
    const swipe = (e: TouchEvent, way: 1 | -1) => {
      let to: T | undefined, width = 1, heights = [0, 0], room = 0, line = [0, 0, 0, 0]
      // Drawn in this much of the way: the pages, the line, and the height between that of one and the other.
      const draw = (part: number) => {
        track.style.transform = `translateX(${way * part * width}px)`
        strip.style.setProperty('--beam-x', `${line[0]! + (line[2]! - line[0]!) * part}px`)
        strip.style.setProperty('--beam-w', `${line[1]! + (line[3]! - line[1]!) * part}`)
        el.style.height = `${tall(part)}px`
      }
      const tall = (part: number) => Math.max(heights[0]! - room, heights[0]! + (heights[1]! - heights[0]!) * part)
      return followSwipe(e, {
        way,
        past: el.clientWidth / 2,
        take() {
          if (scrollsAcross(e.target as Element, way, card)) return false
          rest?.()
          const { tabs, value } = now.current, i = tabs.findIndex((t) => t.id === value)
          to = tabs[i - way]?.id
          if (to === undefined) return false
          flushSync(() => setBeside(to!))
          width = el.clientWidth || 1
          heights = [el.offsetHeight, track.querySelector<HTMLElement>('.beside')!.offsetHeight]
          // A card that is scrolled gets no shorter than keeps it there.
          room = offTop(card) ? roomIn(card) - card.scrollTop : Infinity
          const [on, next] = [i, i - way].map((n) => strip.querySelectorAll<HTMLElement>('[role=tab]')[n]!)
          line = [on!.offsetLeft, on!.offsetWidth, next!.offsetLeft, next!.offsetWidth]
          strip.dataset['held'] = ''
          return 0
        },
        move: (along) => { if (!reducedMotion()) draw(Math.min(1, along / width)) },
        end(along, _velocity, goes, lifted) {
          const turned = goes && lifted, from = reducedMotion() ? 0 : Math.min(1, along / width), goal = turned ? 1 : 0
          const speed = motionAt(el, '--page', '--page-ease')
          const timing = { duration: speed.ms && Math.max(120, speed.ms * Math.abs(goal - from)), easing: speed.ease }
          delete strip.dataset['held']
          draw(goal)
          const runs = [
            track.animate([{ transform: `translateX(${way * from * width}px)` }, { transform: `translateX(${way * goal * width}px)` }], timing),
            el.animate([{ height: `${tall(from)}px` }, { height: `${tall(goal)}px` }], timing),
          ]
          const done = rest = () => {
            if (rest !== done) return
            rest = null
            for (const run of runs) run.cancel()
            track.style.transform = ''
            if (turned) now.current.turn(to!)
            else {
              el.style.height = ''
              flushSync(() => setBeside(null))
            }
          }
          void Promise.allSettled(runs.map((run) => run.finished)).then(done)
        },
      })
    }
    // From the tabs down, wherever in the card: a short page leaves room under it.
    const off = listen(card, 'touchstart', (e) => {
      rest?.()
      if (e.touches.length === 1 && e.touches[0]!.clientY >= strip.getBoundingClientRect().top) letGo = [swipe(e, 1), swipe(e, -1)]
    }, { passive: true })
    return () => {
      off()
      rest = null
      for (const drop of letGo) drop(false)
    }
  }, [])
  return <>
    <PanelTabs label={label} value={value} onChange={turn} tabs={tabs} />
    <div className="tab-pages" ref={box}>
      <div className="tab-track">
        {tabs.filter(({ id }) => id === value || id === beside).map(({ id }, i) => (
          <div key={id} className={`tab-page${id === value ? '' : ` beside ${i ? 'after' : 'before'}`}`} inert={id !== value}>{page(id)}</div>
        ))}
      </div>
    </div>
  </>
}

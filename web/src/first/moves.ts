// What moves in the first screens. The V a start draws in the middle of the window is the one they have (the-v.ts): the
// picture takes it on from there, the devices come out of it one after another, and what is pressed rises. After that the
// picture goes to another place or size in one move, whatever sends it there: a step with more in it, the keyboard, a
// turned phone. Under it the rows go as in every list (rows-glide.ts).

import { useLayoutEffect, type RefObject } from 'react'
import { KB_MOVE, keyboardClock, keyboardUp } from '../keyboard.ts'
import { asSeen, moved, reducedMotion } from '../motion.ts'
import { listen } from '../perf.ts'
import { GLIDE, useRowsGlide } from '../rows-glide.ts'
import { fits } from '../window-fits.ts'
import { takeV, type V } from './the-v.ts'

// How long the V takes to draw its line, and how long that is; half a turn, and from how far away it is seen (styles/36-loading.css).
const DRAWS = 600, INK = 52, TURNS = 630, DEEP = 514

function arrive(page: HTMLElement, tile: HTMLElement, rises: HTMLElement[], v: V) {
  const to = tile.getBoundingClientRect(), small = v.box.width / to.width, svg = tile.querySelector('svg')!
  const draws = DRAWS * v.ink / INK
  const say = (name: string, value: string) => page.style.setProperty(name, value)
  say('--from', `${v.box.x + v.box.width / 2 - to.x - to.width / 2}px ${v.box.y + v.box.height / 2 - to.y - to.height / 2}px`)
  say('--from-scale', `${small}`)
  // It is nearly whole before it sets off.
  say('--wait', `${draws * 0.6}ms`)
  rises.forEach((el, i) => { el.dataset['rises'] = ''; el.style.setProperty('--i', `${i}`) })
  page.dataset['arrives'] = ''
  if (draws) svg.querySelector('.v-line')!.animate({ strokeDasharray: [`${INK}`, `${INK}`], strokeDashoffset: [`${v.ink}`, '0'] }, { duration: draws, easing: 'ease-out' })
  // On to the next side it rests on. Both look the same.
  const rest = Math.ceil(v.turn / 180) * 180, turned = (turn: number) => `perspective(${DEEP / small}px) rotateY(${turn}deg)`
  if (rest) svg.animate([{ transform: turned(v.turn), opacity: v.opacity }, { transform: turned(rest), opacity: 1 }], { duration: Math.max(120, TURNS * (rest - v.turn) / 180), easing: 'ease-out' })
  void moved(page).then(() => { delete page.dataset['arrives'] })
}

export function useFirstMoves(page: RefObject<HTMLElement | null>, side: RefObject<HTMLElement | null>) {
  useRowsGlide(side)
  useLayoutEffect(() => {
    const all = page.current!, below = side.current!, part = (name: string) => all.querySelector<HTMLElement>(name)!
    const card = part('.login-card'), top = part('.first-top'), picture = part('.stage-in'), tile = part('.v-tile'), name = part('.first-name')
    const v = takeV()
    if (v && !reducedMotion() && tile.offsetWidth) arrive(all, tile, [name, ...[...below.children].flatMap((el) => (el.matches('.first-choices') ? [...el.children] : [el]))] as HTMLElement[], v)
    // Where it stands in the window as laid out: what moves it now is not counted.
    const at = (el: HTMLElement) => {
      let x = 0, y = -all.scrollTop
      for (let box: HTMLElement | null = el; box && box !== all; box = box.offsetParent as HTMLElement | null) { x += box.offsetLeft; y += box.offsetTop }
      return { x, y, wide: el.offsetWidth }
    }
    type Place = ReturnType<typeof at>
    const middle = (el: HTMLElement) => { const { x, y, wide } = at(el); return { x: x + wide / 2, y: y + wide / 2, wide } }
    const look = () => ({ picture: middle(tile), name: at(name), side: at(below), card: at(card).y, page: 'page' in all.dataset, keys: keyboardUp(), window: `${innerWidth} ${fits('(pointer: coarse)') ? 0 : innerHeight}` })
    let was = look()
    const runs = new Map<HTMLElement, Animation>()
    const sizes = new ResizeObserver(() => {
      const from = was, now = was = look()
      // With the window's own edge under a pointer all of it keeps to that. A page of its own, where a phone has no picture,
      // comes and goes whole (First.tsx).
      if (reducedMotion() || from.window !== now.window || !from.picture.wide || !now.picture.wide) return
      // In the app the keyboard takes the card and what stands under the picture along (keyboard.ts).
      const keys = [below, card].flatMap((el) => el.getAnimations()).find((a) => a.id === KB_MOVE && a.playState !== 'finished')
      const clock = from.keys !== now.keys ? keyboardClock() : GLIDE, led = keys ? now.card - from.card : 0
      const go = (el: HTMLElement, a: Place, b: Place, size = 1) => {
        const x = a.x - b.x, y = a.y - b.y + led
        if (!x && !y && size === 1) return
        // One that is still on its way goes on from where he sees it.
        const on = asSeen(el, (style) => new DOMMatrix(style.transform))
        runs.get(el)?.cancel()
        const old = `translate(${x + on.e}px, ${y + on.f}px) scale(${size * on.a})`, ride = keys?.effect as KeyframeEffect | undefined
        // As those go: step by step, and from the same moment.
        const run = ride ? el.animate(ride.getKeyframes().map(({ offset, easing }, i, all) => ({ offset, easing, transform: i < all.length - 1 ? old : 'none' })), ride.getTiming()) : el.animate({ transform: [old, 'none'] }, clock)
        if (typeof keys?.startTime === 'number') run.startTime = keys.startTime
        runs.set(el, run)
      }
      go(picture, from.picture, now.picture, from.picture.wide / now.picture.wide)
      // One that was not in sight comes under it, with it.
      go(name, from.name.wide ? from.name : { ...now.name, x: now.name.x + from.picture.x - now.picture.x, y: now.name.y + from.picture.y - now.picture.y }, now.name)
      // Of a page of its own nothing was there before: it comes in its place.
      if (!keys && from.page === now.page) go(below, from.side, now.side)
    })
    for (const el of [all, card, top, below, picture]) sizes.observe(el)
    const offScroll = listen(all, 'scroll', () => { was = look() }, { passive: true })
    return () => { sizes.disconnect(); offScroll() }
  }, [])
}

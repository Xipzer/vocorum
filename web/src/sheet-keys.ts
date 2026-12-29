// A phone's sheets while the iPhone app's keyboard lies over the page (composer.css): a sheet goes up by what is free over it,
// and what is wanting it gives out of its own height, so its head, and the field in it, stay in view. The room is taken off its
// foot once the keyboard lies there, and given back before the keyboard goes: nobody sees the change. Until then it gets no
// shorter: a list that has fewer hits with each letter took its head and the field down from under the finger.
import { asSeen, settleAtOnce } from './motion.ts'
import { safe } from './place.ts'

type Laid = { sheet: Element; up: number; high: number; half: boolean; timer: number }
const laid = new WeakMap<HTMLElement, Laid>()
export const FITS = 'data-kb-fits'
/** Lower than this a surface is made only where the screen leaves it no more. */
const LEAST = 320

const lifted = (el: HTMLElement) => { const t = asSeen(el, (style) => style.translate); return t === 'none' ? 0 : -(parseFloat(t.split(' ')[1] ?? '0') || 0) }

/** Any other surface ends at the keyboard's top by room at its foot (composer.css). One with a height of its own went up by all
 *  of that, its head and the field off the screen, or, held by its top, stayed under the keyboard: it gives it out of its
 *  height, and its head stays where it was, at `rest`. */
export function keepsHead(surface: HTMLElement, rest: number, up: number) {
  surface.removeAttribute(FITS)
  // A dialog's layer and a first screen keep their size, with room inside (composer.css).
  if (surface.matches('.overlay, .login')) return
  const limit = Math.min(rest, Math.max(16, safe().top)), clear = window.innerHeight - up, foot = surface.offsetTop + surface.offsetHeight
  if (surface.offsetTop >= limit && foot <= clear) return
  const end = Math.min(foot, clear)
  surface.style.setProperty('--kb-room', `${Math.min(end - limit, Math.max(LEAST, end - rest))}px`)
  surface.setAttribute(FITS, '')
}

/** The keyboard it was last lifted for. */
export const sheetLift = (layer: HTMLElement) => laid.get(layer)?.up ?? 0

/** The keyboard goes to `up` over the page. `after`: how long it is on its way there (0: it stands). */
export function liftSheet(layer: HTMLElement, up: number, after: number) {
  const lift = (by: number) => layer.style.setProperty('--kb-over', `${by}px`)
  const sheet = layer.querySelector<HTMLElement>(':scope > .sheet'), was = laid.get(layer)
  if (!sheet) return lift(up)
  // One that stands at its half has its foot below the screen: it is drawn up whole as a field in it takes the keyboard.
  const half = sheet.matches('.half') && !(document.activeElement !== sheet && sheet.contains(document.activeElement))
  if (was?.sheet === sheet && was.up === up && was.high === window.innerHeight && was.half === half) return
  window.clearTimeout(was?.timer)
  if (sheet.hasAttribute(FITS)) {
    const top = sheet.offsetTop - lifted(layer)
    sheet.removeAttribute(FITS)
    // Its whole height again, with its top where it is.
    settleAtOnce(layer, () => lift(sheet.offsetTop - top))
  }
  const limit = Math.min(sheet.offsetTop, Math.max(16, safe().top)), own = half ? up : Math.min(up, sheet.offsetTop - limit)
  lift(own)
  const now: Laid = { sheet, up, high: window.innerHeight, half, timer: 0 }
  laid.set(layer, now)
  if (!up || half) return
  const fit = () => {
    sheet.style.setProperty('--kb-gives', `${up - own}px`)
    const room = window.innerHeight - up - limit
    sheet.style.setProperty('--kb-room', `${room}px`)
    sheet.style.setProperty('--kb-least', `${Math.min(room, sheet.offsetHeight)}px`)
    sheet.setAttribute(FITS, '')
    const field = document.activeElement
    if (up > own && field !== sheet && sheet.contains(field)) field!.scrollIntoView({ block: 'nearest' })
  }
  if (after && up > own) now.timer = window.setTimeout(fit, after)
  else fit()
}

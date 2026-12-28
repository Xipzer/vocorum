// What a drawing on a page says by its colour, read off a picture of it: as it is seen, however it is made.
import type { Locator } from 'playwright-core'
import sharp from 'sharp'
import { apart, hex, scaleOf, themeFile, TURNS, type Colour } from './scale-kit.ts'

/** A picture as it is seen: the colour at so many pixels from its left and its top. */
export async function seenIn(png: Buffer) {
  const { data, info: { width, height } } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width, height, at: (x: number, y: number) => { const from = (Math.floor(y) * width + Math.floor(x)) * 3; return [0, 1, 2].map((i) => data[from + i]! / 255) as Colour } }
}
export const picture = async (drawn: Locator) => seenIn(await drawn.screenshot({ animations: 'disabled' }))
/** Which place on a theme's scale has that colour, in per cent, from where the scale turns (green, or less) to its end (red); or white, or the accent. */
export function levelOf(theme: string | undefined, seen: Colour, off = 0.04): number | 'white' | 'accent' {
  const { at, white, accent } = scaleOf(themeFile(theme)), [well, , red] = TURNS.map((v) => Math.round(v * 100)) as Colour
  const nearest = Array.from({ length: red - well + 1 }, (_, i) => well + i).reduce((best, now) => (apart(at(now / 100), seen) < apart(at(best / 100), seen) ? now : best))
  const far: Array<[number, number | 'white' | 'accent']> = [[apart(at(nearest / 100), seen), nearest], [apart(white, seen), 'white'], [apart(accent, seen), 'accent']], [to, is] = far.reduce((best, now) => (now[0] < best[0] ? now : best))
  if (to > off) throw new Error(`${hex(seen)} is nowhere on the scale of ${theme ?? 'the app'}, nor its white or its accent: nearest is ${hex(at(nearest / 100))}`)
  return is
}
/** The same of a bar or a ring: read off a picture of it, just before its tip, or where it begins. */
export async function says(drawn: Locator, from: 'tip' | 'start' = 'tip') {
  const { theme, part, ring } = await drawn.evaluate((el) => ({ theme: document.documentElement.dataset['theme'], part: Number(getComputedStyle(el.querySelector('i')!).getPropertyValue('--part')), ring: el.matches('.usage-ring') && ['--hole', '--rim'].map((name) => parseFloat(getComputedStyle(el).getPropertyValue(name)) / 100) }))
  const { width, height, at } = await picture(drawn), end = from === 'tip' ? part * 2 * Math.PI - 0.3 : 0.2, far = ring && ((ring[0]! + ring[1]!) / 2) * (width / 2)
  return levelOf(theme, far ? at(width / 2 + far * Math.sin(end), height / 2 - far * Math.cos(end)) : at(from === 'tip' ? Math.max(2, part * width - 3) : 4, height / 2))
}
/** Whether a level that was read is the colour of so many per cent: to two of them, for a short bar's tip is read a little early. */
export const about = (percent: number, to = 2) => (is: number | 'white' | 'accent') => typeof is === 'number' && Math.abs(is - Math.min(TURNS[2] * 100, Math.max(TURNS[0] * 100, percent))) <= to

/** What is said in each of these, and the colour it is said in, by the name of its token. */
export const inked = (all: Locator) => all.evaluateAll((all) => all.map((el): [string, string] => {
  const text = el.textContent!, is = getComputedStyle(el).color, probe = el.appendChild(document.createElement('i'))
  const token = ['--text-strong', '--text', '--text-muted', '--text-faint', '--danger-text'].find((one) => { probe.style.color = `var(${one})`; return getComputedStyle(probe).color === is })
  probe.remove()
  return [text, token ?? is]
}))
/** What is said on a page in amber or in green, and what is drawn on it in them, bars and rings aside. */
export const hued = (page: Locator) => page.evaluate((page) => {
  const probe = page.appendChild(document.createElement('i')), hues = ['--warn-text', '--warn-icon', '--warn', '--level-warn', '--ok-text', '--ok', '--level-ok'].map((one) => { probe.style.color = `var(${one})`; return getComputedStyle(probe).color })
  probe.remove()
  return [...page.querySelectorAll('*')].filter((el) => !el.closest('[data-measure], .avatar') && el.checkVisibility()).flatMap((el) => {
    const s = getComputedStyle(el), says = [...el.childNodes].some((one) => one.nodeType === 3 && one.textContent!.trim())
    return (says && hues.includes(s.color)) || [s, getComputedStyle(el, '::before')].some((one) => hues.includes(one.backgroundColor)) ? [`${el.localName}${[...el.classList].map((c) => `.${c}`).join('')} ${el.textContent}`] : []
  })
})

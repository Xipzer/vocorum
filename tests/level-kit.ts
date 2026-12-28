// What level-source-kit.ts asks of the sources, asked of the page (every-surface.browser.test.ts): a bar in its track, a ring drawn in part
// and a row of columns stand in something that says what it measures, however they are made. Each of them, a line and what is under it have
// the colour that goes with it, that of the scale or the accent: white is for what has none, grey for the words and the tracks.
import type { Page } from 'playwright-core'
import { NO_MEASURE } from './level-source-kit.ts'

export type Level = { is: string; as: 'bar' | 'ring' | 'columns' | 'line' | 'area'; named: boolean; /** It has a value and a colour, and is drawn in white or grey. */ grey: boolean }
/** Every level drawn on the page that is not one of `none`. */
export const drawnLevels = (p: Page, none = NO_MEASURE): Promise<Level[]> => p.evaluate((none) => {
  const seen = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }), on = (el: Element) => el.getBoundingClientRect()
  const near = (a: number, b: number) => Math.abs(a - b) <= 1
  // What is drawn in a gradient of its picture has the colours of that.
  const ink = (el: Element) => { const s = getComputedStyle(el); return el instanceof SVGElement ? (s.stroke === 'none' ? s.fill : s.stroke) : `${s.backgroundColor} ${s.backgroundImage}` }
  const colours = (el: Element) => { const is = ink(el), of = /^url\("#([^"]+)"\)/.exec(is)?.[1]; return of ? [...document.getElementById(of)!.children].map((stop) => getComputedStyle(stop).stopColor) : is.match(/(?:rgba?|color|oklab|oklch)\([^()]*\)/g) ?? [] }
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const rgba = (colour: string) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = colour; paint.fillRect(0, 0, 1, 1); return paint.getImageData(0, 0, 1, 1).data }
  const painted = (el: Element) => colours(el).some((one) => rgba(one)[3]! > 8)
  const without = (colour: string) => { const [r, g, b, a] = rgba(colour) as unknown as [number, number, number, number]; return a <= 8 || Math.max(r, g, b) - Math.min(r, g, b) <= 24 }
  const out: Level[] = [], add = (as: Level['as'], whole: Element, drawn: Element) => {
    if (drawn.closest(none) || whole.querySelector(none)) return
    const says = [drawn.parentElement?.parentElement, drawn.parentElement, drawn].flatMap((el) => (el ? `${el.localName}${[...el.classList].map((c) => `.${c}`).join('')}` : [])).join(' > ')
    const of = drawn.closest('[data-measure]')
    out.push({ is: says, as, named: !!of, grey: !!of && !without(getComputedStyle(of).getPropertyValue('--hue')) && !drawn.closest('[data-none]') && colours(drawn).every(without) })
  }
  for (const whole of document.querySelectorAll('body *')) {
    if (!seen(whole)) continue
    const at = on(whole), parts = [...whole.children].filter(seen)
    // Lying: as high as its track and shorter, from the same edge.
    if (whole instanceof HTMLElement && at.height >= 2 && at.height <= 16 && at.width >= 24 && painted(whole)) {
      const drawn = parts.find((el) => { const r = on(el); return near(r.left, at.left) && near(r.top, at.top) && near(r.height, at.height) && r.width < at.width - 1 && r.width > 0 && painted(el) && !el.textContent!.trim() })
      if (drawn) add('bar', whole, drawn)
    }
    // Round: one of two on the same line has a gap.
    if (whole.localName === 'circle' || whole.localName === 'path') {
      const s = getComputedStyle(whole), track = [...whole.parentElement!.children].find((el) => el !== whole && el.localName === whole.localName && ['d', 'r', 'cx', 'cy'].every((a) => el.getAttribute(a) === whole.getAttribute(a)))
      if (track && s.stroke !== 'none' && s.strokeDasharray !== 'none') add('ring', whole.parentElement!, whole)
    }
    if (whole.localName === 'polyline' && whole.closest('[data-measure]')) add(getComputedStyle(whole).stroke === 'none' ? 'area' : 'line', whole.parentElement!, whole)
    // Standing: at least four on one foot, as wide as each other, and not as high.
    if (whole instanceof HTMLElement && parts.length >= 4) {
      const columns = parts.map((el) => (el.children.length === 1 && !painted(el) ? el.firstElementChild! : el)).filter((el) => !el.textContent!.trim() && painted(el)), all = columns.map(on)
      if (columns.length >= 4 && all.every((r) => near(r.width, all[0]!.width) && near(r.bottom, all[0]!.bottom) && r.width <= 60) && new Set(all.map((r) => Math.round(r.height))).size > 2) add('columns', whole, columns[0]!)
    }
  }
  return out
}, Object.values(none).flat().map((one) => `.${one}`).join())
/** What has the colour of a measure and is no drawing of the number: a glow or an outline, a ground, a word. What is wrong has the
 *  colour of that in words too. */
const elsewhere = (p: Page, none = NO_MEASURE) => p.evaluate((none) => {
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const rgb = (colour: string) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = colour; paint.fillRect(0, 0, 1, 1); return [...paint.getImageData(0, 0, 1, 1).data] }
  const out: string[] = []
  for (const el of document.querySelectorAll('[data-measure], [data-measure] *')) {
    if (el.closest(`[data-wrong], [data-none], ${none}`) || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
    const s = getComputedStyle(el), hue = rgb(s.getPropertyValue('--hue')), white = Math.max(...hue.slice(0, 3)) - Math.min(...hue.slice(0, 3)) <= 24, scale = s.getPropertyValue('--low') !== s.getPropertyValue('--high'), says = [...el.childNodes].some((one) => one.nodeType === 3 && one.textContent!.trim())
    // A breath of it is not quite the same three numbers.
    const has = (css: string) => (css.match(/(?:rgba?|color|oklab|oklch)\([^()]*\)/g) ?? []).some((one) => { const is = rgb(one); return is[3]! > 8 && [0, 1, 2].every((i) => Math.abs(is[i]! - hue[i]!) <= 6) })
    const wrong = [
      (has(s.boxShadow) || has(s.filter) || (s.outlineStyle !== 'none' && !el.matches(':focus-visible') && has(s.outlineColor)) || (parseFloat(s.borderTopWidth) > 0 && has(s.borderTopColor))) && 'a glow or an outline in it',
      // A stretch of a day is a drawing too, and as high as a finger can press.
      has(s.backgroundColor) && ((scale && el.getBoundingClientRect().height > 16) || !!el.textContent!.trim()) && 'a ground in it',
      says && has(s.color) && 'words in it',
    ].filter(Boolean)
    if (!white && wrong.length) out.push(`${el.localName}${[...el.classList].map((c) => `.${c}`).join('')}: the colour of a measure is in the drawing alone, not ${wrong.join(' and ')}`)
  }
  return out
}, Object.values(none).flat().map((one) => `.${one}`).join())
/** Those that say of no measure, or have a colour and are white or grey, and what has their colour without being one. */
export const levels = async (p: Page, none = NO_MEASURE) => [...new Set([...(await drawnLevels(p, none)).flatMap(({ is, as, named, grey }) =>
  !named ? [`${as === 'columns' ? 'columns' : `a ${as}`} (${is}) that does not say what it measures: data-measure, or a line with the reason in NO_MEASURE`] : grey ? [`${/^[ac]/.test(as) ? as : `a ${as}`} (${is}) in white or grey: it has the colour of its level, or the accent`] : []), ...await elsewhere(p, none)])]

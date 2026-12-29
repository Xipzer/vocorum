// The scale of how full something is, worked out from the sources as the browser does (web/src/styles/68-measures.css): the colours a
// theme gives it, mixed in oklch between the places where it turns. And the white and the accent of what has no place on it.
import fs from 'node:fs'
import path from 'node:path'

const dir = path.resolve(import.meta.dirname, '../web/src'), read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
export const SHEET = read('styles/68-measures.css')
export type Colour = [number, number, number]

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), curved = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
const light = (c: Colour) => { const [r, g, b] = c.map(linear) as Colour; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
export const contrast = (a: Colour, b: Colour) => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
export const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Colour
export const hex = (c: Colour) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`
/** `rgb(r g b / a)` over a ground. */
const over = (fill: string, ground: Colour) => { const [r, g, b, a] = fill.match(/[\d.]+/g)!.map(Number) as [number, number, number, number]; return ground.map((v, i) => v * (1 - a) + ([r, g, b][i]! / 255) * a) as Colour }

const lch = (c: Colour): Colour => {
  const [r, g, b] = c.map(linear) as Colour
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt) as Colour
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(x, y), Math.atan2(y, x)]
}
/** How far two colours are apart to the eye, in oklab: about .02 is just seen, side by side. */
export const apart = (a: Colour, b: Colour) => { const [[l, c, h], [m, d, i]] = [lch(a), lch(b)]; return Math.hypot(l - m, c * Math.cos(h) - d * Math.cos(i), c * Math.sin(h) - d * Math.sin(i)) }
const mixed = (from: Colour, to: Colour, part: number) => {
  const a = lch(from), b = lch(to), turn = ((b[2] - a[2] + 3 * Math.PI) % (2 * Math.PI)) - Math.PI
  return painted([a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part, a[2] + turn * part])
}
const painted = ([L, C, h]: Colour) => {
  const x = C * Math.cos(h), y = C * Math.sin(h)
  const l = (L + 0.3963377774 * x + 0.2158037573 * y) ** 3, m = (L - 0.1055613458 * x - 0.0638541728 * y) ** 3, s = (L - 0.0894841775 * x - 1.291485548 * y) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((v) => Math.min(1, Math.max(0, curved(Math.max(0, v))))) as Colour
}

/** The accent as a theme draws it in a line or a sign: as light as its grounds need (--accent-mark, 01-tokens-base.css). */
function markOf(file: string, accent: Colour): Colour {
  const base = read('styles/01-tokens-base.css'), theme = /theme-discord-(\w+)/.exec(file)?.[1]
  const end = (name: string) => { const all = [...base.matchAll(new RegExp(`(:root(?:\\[data-theme='(\\w+)'\\])?) \\{[^}]*?--accent-mark-${name}: ([\\d.]+)`, 'g'))]; return Number((all.find((m) => m[2] === theme) ?? all.find((m) => !m[2])!)[3]) }
  const [l, c, h] = lch(accent)
  return painted([Math.min(end('light'), Math.max(end('dark'), l)), c, h])
}

/** Where it turns: green to there, amber there, red from there. */
export const TURNS = ['well', 'turn', 'end'].map((name) => Number(new RegExp(`^\\[data-measure\\] \\{.*--${name}: ([\\d.]+);`, 'm').exec(SHEET)![1])) as Colour

/** The scale of a theme (a file of web/src), and all a bar or a ring of it can lie on: `grounds`, and its track on each. */
export function scaleOf(file: string) {
  const css = read(file), all = (name: string): string[] => [...css.matchAll(new RegExp(`^\\s*${name}: ([^;]+);`, 'gm'))].map((m) => m[1]!).flatMap((is) => (/^var\((--[\w-]+)\)$/.exec(is) ? all(is.slice(4, -1)) : [is]))
  const [ok, warn, danger] = ['--level-ok', '--level-warn', '--level-danger'].map((name) => rgb(all(name)[0]!)) as [Colour, Colour, Colour], [well, turn, end] = TURNS
  const at = (part: number) => (part <= turn ? mixed(ok, warn, Math.max(0, (part - well) / (turn - well))) : mixed(warn, danger, Math.min(1, (part - turn) / (end - turn))))
  // The cards of Machines are a step off --bg-3 (dashboard-panels.css).
  const card = rgb(all('--bg-3')[0]!).map((v, i) => v * 0.96 + rgb(all('--text-strong')[0]!)[i]! * 0.04) as Colour
  const grounds = [card, ...['--bg-2', '--group', '--sheet', '--menu-bg'].flatMap(all).filter((is) => is.startsWith('#')).map(rgb)]
  return { at, white: rgb(all('--text')[0]!), accent: markOf(file, rgb(all('--accent')[0]!)), grounds: grounds.map((ground) => ({ ground, track: over(all('--fill-control-hover')[0]!, ground) })) }
}
export const themeFile = (theme?: string) => (theme ? `theme-discord-${theme}.css` : 'styles/01-tokens-base.css')

// The app icon choices, drawn from one mark: `node scripts/app-icons.mjs` writes
// web/public/icons/<id>.svg, the tab's small cut of each in web/public/icons/small/<id>.svg, and
// web/src/app-icons.json, and the page's own icon in the first colourway (web/public/icon.svg with
// its corners rounded, icon-192.png and icon-512.png painted from it, and its small cut
// web/public/favicon.svg for the tab). To change the logo, change MARK; to add a choice, add a colourway. Each tile is a
// full-bleed 48 square with no corners and no transparency (iOS and the browser mask it).
// tests/app-icons.test.ts fails while the files differ from what this draws.

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The original V. Round caps and join extend the centre line by half a stroke on every side.
export const MARK = (ink, width = 4.5, extra = '') => `<path d="M12 14 24 34 36 14" fill="none" stroke="${ink}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`
export const INK_BOX = { x: 9.75, y: 11.75, width: 28.5, height: 24.5 }

// In picker order; the first is the default. `tile` is a solid colour or a pair of
// diagonal gradient stops. The small cut uses a solid ground and plain ink at 16 to 32 pixels.
// `finish`: 'satin' is brushed metal, as Discord's own icon reads on a phone: light from the top,
// a soft fall-off to the foot, a lit rim and a soft shadow under the mark, which is lit at its
// top and picks up the ground's colour at its foot. Every flat colour has a satin twin.
// 'mercury' is a liquid silver ground under a satin mark.
// 'glass' is drawn by iOS itself, live, from two layers (iosLayers): the tile here is its picture for the picker, as an
// iPhone shows it in Light. `only: 'ios'`: nothing else can draw it, so no other place offers it.
const FLAT = [
  { id: 'blurple', name: 'Blurple', tile: '#5865f2', ink: '#ffffff' },
  { id: 'vocorum', name: 'Vocorum', tile: '#060608', ink: '#00d2ff' },
  { id: 'pink', name: 'Pink', tile: '#060608', ink: '#ff2e88' },
  { id: 'cyan', name: 'Cyan', tile: '#00d2ff', ink: '#060608' },
  { id: 'paper', name: 'Paper', tile: '#f2f3f5', ink: '#060608' },
  { id: 'onyx', name: 'Onyx', tile: '#000000', ink: '#ffffff' },
  { id: 'dusk', name: 'Dusk', tile: ['#0090af', '#ff2e88'], ink: '#ffffff' },
]
const satin = (id) => ({ ...FLAT.find((c) => c.id === id), id: `${id}-satin`, name: `${FLAT.find((c) => c.id === id).name} Satin`, finish: 'satin' })
// By finish, so what is alike stands together, and each finish in the same order of colours.
export const COLOURWAYS = [
  ...FLAT.map((c) => satin(c.id)),
  { ...FLAT[0], id: 'blurple-glass', name: 'Blurple Glass', finish: 'glass', only: 'ios' },
  { id: 'mercury', name: 'Mercury', tile: '#d9dbe3', ink: '#5865f2', finish: 'mercury' },
  ...FLAT,
]
// Choices taken out, and the one each becomes: a device that kept one shows its twin.
export const RETIRED = { 'blurple-liquid': 'blurple-satin', 'onyx-liquid': 'onyx-satin' }

// The page's own icon is not masked by anything, so its corners are cut here.
const ROUND = 10
// The squircle iOS and the Dock cut a full tile to, as a rounded square: where a rim is drawn.
const MASK = 10.8

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
/** `a` moved toward `b` by `t` (0 to 1). */
export const mix = (a, b, t) => '#' + hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * t).toString(16).padStart(2, '0')).join('')
const W = '#ffffff', K = '#000000'
const grad = (id, [x1, y1, x2, y2], stops, user) =>
  `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${user ? ' gradientUnits="userSpaceOnUse"' : ''}>${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}"${a < 1 ? ` stop-opacity="${a}"` : ''}/>`).join('')}</linearGradient>`
// The mark's light runs from the top of its ink to its foot, the same for every finish.
const inkSpan = (id, stops) => grad(id, [0, INK_BOX.y, 0, INK_BOX.y + INK_BOX.height], stops, true)
const dark = (c) => hex(c).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0) < 128
// The soft shadow under the mark: its ink blurred by BLUR and dropped by DROP, in the ground's shade.
const BLUR = 0.7, DROP = 0.8
const shadow = (tile, strength) =>
  `<filter id="d" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur in="SourceAlpha" stdDeviation="${BLUR}"/><feOffset dy="${DROP}" result="b"/><feFlood flood-color="${mix(tile, K, 0.65)}" flood-opacity="${strength}"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
// The same shadow without a filter, for a tile a browser draws as a picture: WebKit paints an SVG
// filter inside an <img> or a CSS url() at one pixel per CSS pixel, so on a 3x screen the whole
// mark goes soft (Satin and Mercury blurred beside the flat tiles on an iPhone).
// Strokes 0.4 apart, widest and faintest first, each with the opacity that brings the stack to
// the blurred edge's coverage there: the shadow's strength times the normal curve's tail.
const tail = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2), e = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x / 2); return x >= 0 ? e / 2 : 1 - e / 2 }
const softShadow = (tile, strength) => {
  const colour = mix(tile, K, 0.65)
  let below = 0
  const layers = []
  for (let r = 1.4; r > -1.5; r -= 0.4) {
    const reach = Math.round(r * 10) / 10
    const cover = strength * tail((reach - 0.2) / BLUR)
    const alpha = 1 - (1 - cover) / (1 - below)
    below = cover
    layers.push(MARK(colour, Math.round((4.5 + 2 * reach) * 10) / 10, ` stroke-opacity="${alpha.toFixed(3)}"`))
  }
  return `<g transform="translate(0 ${DROP})">${layers.join('')}</g>`
}
// A lit upper rim and a shaded foot, inside the curve the tile is shown with (a full tile is cut
// by iOS and the Dock, so its rim follows their curve while its ground stays square).
const rim = (rx, top, foot) => [
  grad('r', [0, 0, 0, 1], [[0, W, top], [0.22, W, 0], [0.78, K, 0], [1, K, foot]]),
  `<rect x="0.3" y="0.3" width="47.4" height="47.4" rx="${(rx || MASK) - 0.3}" fill="none" stroke="url(#r)" stroke-width="0.6"/>`,
]
const square = (rx, fill) => `<rect width="48" height="48"${rx ? ` rx="${rx}"` : ''} fill="${fill}"/>`
// The curved reflection across the top of a polished ground, inside its corners.
const sky = (rx) => `<path d="M0 ${rx}${rx ? `A${rx} ${rx} 0 0 1 ${rx} 0H${48 - rx}A${rx} ${rx} 0 0 1 48 ${rx}` : 'H48'}V18C36 23.5 12 23.5 0 18Z" fill="url(#s)"/>`

// A two-colour ground runs from the top left to the bottom right.
// Use its midpoint for the tab, the shadow and the tint at the foot of the V.
const baseColour = (tile) => Array.isArray(tile) ? mix(tile[0], tile[1], 0.5) : tile
const diagonal = [0, 0, 1, 1]
// `picture`: drawn by a browser as an image (no filter); otherwise painted to PNG, where it may use one.
const FINISHES = {
  satin: (c, rx, picture) => {
    const [r, edge] = rim(rx, 0.55, 0.25)
    const tile = baseColour(c.tile)
    const [start, end] = Array.isArray(c.tile) ? c.tile : [tile, tile]
    const foot = dark(c.ink) ? mix(c.ink, K, 0.18) : mix(c.ink, tile, 0.32)
    return {
      defs: grad('t', Array.isArray(c.tile) ? diagonal : [0.25, 0, 0.75, 1], [[0, mix(start, W, 0.12)], [0.5, tile], [1, mix(end, K, 0.16)]]) +
        `<radialGradient id="s" cx="14" cy="3" r="34" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${W}" stop-opacity="0.24"/><stop offset="1" stop-color="${W}" stop-opacity="0"/></radialGradient>` +
        r + inkSpan('i', [[0, mix(c.ink, W, 0.4)], [0.38, c.ink], [0.72, mix(c.ink, foot, 0.55)], [1, foot]]) + (picture ? '' : shadow(tile, 0.45)),
      ground: square(rx, 'url(#t)') + square(rx, 'url(#s)'),
      edge,
      mark: picture ? softShadow(tile, 0.45) + MARK('url(#i)') : `<g filter="url(#d)">${MARK('url(#i)')}</g>`,
    }
  },
  mercury: (c, rx, picture) => {
    const [r, edge] = rim(rx, 0.9, 0.3)
    return {
      defs: grad('t', [0.15, 0, 0.85, 1], [[0, '#fbfcff'], [0.4, '#d3d6e0'], [0.62, '#b3b8c8'], [1, '#e9ebf1']]) +
        grad('s', [0, 0, 0, 1], [[0, W, 0.5], [1, W, 0]]) + r +
        inkSpan('i', [[0, mix(c.ink, W, 0.28)], [0.55, c.ink], [1, mix(c.ink, K, 0.22)]]) + (picture ? '' : shadow('#8a90a6', 0.5)),
      ground: square(rx, 'url(#t)') + sky(rx),
      edge,
      mark: picture ? softShadow('#8a90a6', 0.5) + MARK('url(#i)') : `<g filter="url(#d)">${MARK('url(#i)')}</g>`,
    }
  },
  glass: (c, rx, picture) => ({
    // iOS sets the light upright, whatever way the document gives it.
    defs: grad('t', [0, 0, 0, 1], glassGround(c).map((v, i) => [i, v])) +
      grad('r', [0, 0, 0, 1], [[0, mix(c.tile, W, 0.45), 0.7], [0.3, mix(c.tile, W, 0.3), 0.4], [1, mix(c.tile, W, 0.45), 0.7]]) +
      inkSpan('i', [[0, c.ink], [0.3, mix(c.ink, c.tile, 0.03)], [0.93, mix(c.ink, c.tile, 0.45)], [1, mix(c.ink, c.tile, 0.12)]]) + (picture ? '' : shadow(c.tile, 0.4)),
    ground: square(rx, 'url(#t)') + `<rect x="0.25" y="0.25" width="47.5" height="47.5" rx="${(rx || MASK) - 0.25}" fill="none" stroke="url(#r)" stroke-width="0.5"/>`,
    mark: picture ? softShadow(c.tile, 0.4) + MARK('url(#i)') : `<g filter="url(#d)">${MARK('url(#i)')}</g>`,
  }),
}

// A glass icon's ground, lit at its top as the satin one's.
const GLASS_LIGHT = [0.25, 0, 0.75, 1]
const glassGround = (c) => [mix(c.tile, W, 0.12), mix(c.tile, K, 0.16)]
/** What iOS draws a glass choice from (an Icon Composer document, AppIcon-<id>.icon): the ground, and the mark as the one
 * layer of glass on it. Light, dark, clear and tinted are all iOS's own from these. */
export function iosLayers(c) {
  const srgb = (v) => `srgb:${[...hex(v).map((n) => (n / 255).toFixed(5)), '1.00000'].join(',')}`
  const [x1, y1, x2, y2] = GLASS_LIGHT
  return {
    'icon.json': JSON.stringify({
      fill: { 'linear-gradient': glassGround(c).map(srgb), orientation: { start: { x: x1, y: y1 }, stop: { x: x2, y: y2 } } },
      groups: [{ layers: [{ glass: true, 'image-name': 'mark.svg', name: 'mark' }], shadow: { kind: 'neutral', opacity: 0.5 }, specular: true, translucency: { enabled: true, value: 0.5 } }],
      'supported-platforms': { squares: ['iOS'] },
    }, null, 2) + '\n',
    'Assets/mark.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="1024" height="1024">${MARK(c.ink)}</svg>\n`,
  }
}

/** A choice's tile and mark, without the <svg> around them. `rx` rounds the ground (and its rim);
 * `flat` draws a finished choice in its flat colours, for the small sizes; `picture` draws it for a
 * browser to show as an image (web/public), with no filter; `disc` draws it to be cut to a
 * circle: the mark that much lower, and no rim, which follows the corners of a square. */
export function tileBody(c, rx = 0, flat = false, picture = false, disc = 0) {
  const lower = (mark) => disc ? `<g transform="translate(0 ${disc})">${mark}</g>` : mark
  if (!c.finish || flat) {
    const wash = !flat && Array.isArray(c.tile) && grad('g', diagonal, [[0, c.tile[0]], [1, c.tile[1]]])
    const ground = wash ? `<defs>${wash}</defs>${square(rx, 'url(#g)')}` : square(rx, baseColour(c.tile))
    return `${ground}\n  ${lower(MARK(c.ink))}`
  }
  const f = FINISHES[c.finish](c, rx, picture)
  return `<defs>${f.defs}</defs>\n  ${f.ground}${disc ? '' : f.edge ?? ''}\n  ${lower(f.mark)}`
}
/** The mark alone with its finish (no ground), for iOS's dark appearance. */
export const markBody = (c) => {
  if (!c.finish) return MARK(c.ink)
  const f = FINISHES[c.finish](c, 0)
  return `<defs>${f.defs}</defs>${f.mark}`
}
const svg = (c, rx, flat, picture = true) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="512" height="512">\n  ${tileBody(c, rx, flat, picture)}\n</svg>\n`
/** The page's own icon as the PNGs are painted from it (a painter draws the filter at full size). */
export const pageIconSource = () => svg(COLOURWAYS[0], ROUND, false, false)

/** Every text file this writes, by its path from the repository's root. */
export function appIconFiles() {
  return {
    ...Object.fromEntries(COLOURWAYS.map((c) => [`web/public/icons/${c.id}.svg`, svg(c)])),
    // A browser tab draws its icon at 16 pixels: there each choice is its small cut.
    ...Object.fromEntries(COLOURWAYS.map((c) => [`web/public/icons/small/${c.id}.svg`, svg(c, 0, true)])),
    'web/public/icon.svg': svg(COLOURWAYS[0], ROUND),
    'web/public/favicon.svg': svg(COLOURWAYS[0], ROUND, true),
    'web/src/app-icons.json': `[\n${COLOURWAYS.map((c) => `  { "id": "${c.id}", "name": "${c.name}"${c.only ? `, "only": "${c.only}"` : ''} }`).join(',\n')}\n]\n`,
    'web/src/app-icons-retired.json': JSON.stringify(RETIRED, null, 2) + '\n',
  }
}
/** The page's icon as pictures (the home-screen and install icons), by size. */
export const PAGE_PNGS = { 192: 'web/public/icon-192.png', 512: 'web/public/icon-512.png' }

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  const files = appIconFiles()
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  // Painted as apps/desktop/scripts/icons.mjs paints them, so either script leaves the same pictures.
  const { default: sharp } = await import('sharp')
  for (const [size, file] of Object.entries(PAGE_PNGS)) await sharp(Buffer.from(pageIconSource())).resize(Number(size), Number(size)).ensureAlpha().png().toFile(path.join(root, file))
}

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
export const MARK = (ink) => `<path d="M12 14 24 34 36 14" fill="none" stroke="${ink}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`
export const INK_BOX = { x: 9.75, y: 11.75, width: 28.5, height: 24.5 }

// In picker order; the first is the default. `tile` and `ink` are the flat colours: the flat
// choices are drawn in them, and a finished choice uses them for its small cut (16 to 32 pixels,
// where a sheen would only blur the mark) and as the base its sheen is shaded from.
// `finish`: 'satin' is brushed metal, as Discord's own icon reads on a phone: light from the top,
// a soft fall-off to the foot, a lit rim and a soft shadow under the mark, which is lit at its
// top and picks up the ground's colour at its foot. 'liquid' is polished, mercury-like metal:
// the mark mirrors a horizon (a bright sky, one dark band, a bright floor) under a sharp
// highlight, and the ground has a curved reflection across its top. 'mercury' is a liquid
// silver ground under a satin mark.
export const COLOURWAYS = [
  { id: 'blurple-satin', name: 'Blurple Satin', tile: '#5865f2', ink: '#ffffff', finish: 'satin' },
  { id: 'blurple-liquid', name: 'Blurple Liquid', tile: '#5865f2', ink: '#ffffff', finish: 'liquid' },
  { id: 'mercury', name: 'Mercury', tile: '#d9dbe3', ink: '#5865f2', finish: 'mercury' },
  { id: 'onyx-liquid', name: 'Onyx Liquid', tile: '#000000', ink: '#ffffff', finish: 'liquid' },
  { id: 'vocorum', name: 'Vocorum', tile: '#060608', ink: '#00d2ff' },
  { id: 'pink', name: 'Pink', tile: '#060608', ink: '#ff2e88' },
  { id: 'blurple', name: 'Blurple', tile: '#5865f2', ink: '#ffffff' },
  { id: 'cyan', name: 'Cyan', tile: '#00d2ff', ink: '#060608' },
  { id: 'paper', name: 'Paper', tile: '#f2f3f5', ink: '#060608' },
  { id: 'onyx', name: 'Onyx', tile: '#000000', ink: '#ffffff' },
]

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
const shadow = (tile, strength) =>
  `<filter id="d" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur in="SourceAlpha" stdDeviation="0.7"/><feOffset dy="0.8" result="b"/><feFlood flood-color="${mix(tile, K, 0.65)}" flood-opacity="${strength}"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
// A lit upper rim and a shaded foot, inside the curve the tile is shown with (a full tile is cut
// by iOS and the Dock, so its rim follows their curve while its ground stays square).
const rim = (rx, top, foot) => [
  grad('r', [0, 0, 0, 1], [[0, W, top], [0.22, W, 0], [0.78, K, 0], [1, K, foot]]),
  `<rect x="0.3" y="0.3" width="47.4" height="47.4" rx="${(rx || MASK) - 0.3}" fill="none" stroke="url(#r)" stroke-width="0.6"/>`,
]
const square = (rx, fill) => `<rect width="48" height="48"${rx ? ` rx="${rx}"` : ''} fill="${fill}"/>`
// The curved reflection across the top of a polished ground, inside its corners.
const sky = (rx) => `<path d="M0 ${rx}${rx ? `A${rx} ${rx} 0 0 1 ${rx} 0H${48 - rx}A${rx} ${rx} 0 0 1 48 ${rx}` : 'H48'}V18C36 23.5 12 23.5 0 18Z" fill="url(#s)"/>`

const FINISHES = {
  satin: (c, rx) => {
    const [r, edge] = rim(rx, 0.55, 0.25)
    const foot = dark(c.ink) ? mix(c.ink, K, 0.18) : mix(c.ink, c.tile, 0.32)
    return {
      defs: grad('t', [0.25, 0, 0.75, 1], [[0, mix(c.tile, W, 0.12)], [0.5, c.tile], [1, mix(c.tile, K, 0.16)]]) +
        `<radialGradient id="s" cx="14" cy="3" r="34" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${W}" stop-opacity="0.24"/><stop offset="1" stop-color="${W}" stop-opacity="0"/></radialGradient>` +
        r + inkSpan('i', [[0, mix(c.ink, W, 0.4)], [0.38, c.ink], [0.72, mix(c.ink, foot, 0.55)], [1, foot]]) + shadow(c.tile, 0.45),
      ground: square(rx, 'url(#t)') + square(rx, 'url(#s)') + edge,
      mark: `<g filter="url(#d)">${MARK('url(#i)')}</g>`,
    }
  },
  liquid: (c, rx) => {
    const [r, edge] = rim(rx, 0.75, 0.35)
    const lit = dark(c.tile) ? 0.22 : 0.16
    return {
      defs: grad('t', [0.2, 0, 0.8, 1], [[0, mix(c.tile, W, dark(c.tile) ? 0.2 : 0.16)], [0.45, mix(c.tile, W, dark(c.tile) ? 0.05 : 0.02)], [1, mix(c.tile, K, 0.3)]]) +
        grad('s', [0, 0, 0, 1], [[0, W, lit], [1, W, 0.02]]) + r +
        inkSpan('i', [[0, W], [0.3, mix(c.ink, c.tile, 0.12)], [0.47, mix(c.ink, c.tile, 0.42)], [0.5, mix(mix(c.ink, c.tile, 0.7), K, 0.15)], [0.56, mix(c.ink, c.tile, 0.25)], [0.8, W], [1, mix(c.ink, c.tile, 0.18)]]) +
        shadow(c.tile, 0.6),
      ground: square(rx, 'url(#t)') + sky(rx) + edge,
      mark: `<g filter="url(#d)">${MARK('url(#i)')}</g>`,
    }
  },
  mercury: (c, rx) => {
    const [r, edge] = rim(rx, 0.9, 0.3)
    return {
      defs: grad('t', [0.15, 0, 0.85, 1], [[0, '#fbfcff'], [0.4, '#d3d6e0'], [0.62, '#b3b8c8'], [1, '#e9ebf1']]) +
        grad('s', [0, 0, 0, 1], [[0, W, 0.5], [1, W, 0]]) + r +
        inkSpan('i', [[0, mix(c.ink, W, 0.28)], [0.55, c.ink], [1, mix(c.ink, K, 0.22)]]) + shadow('#8a90a6', 0.5),
      ground: square(rx, 'url(#t)') + sky(rx) + edge,
      mark: `<g filter="url(#d)">${MARK('url(#i)')}</g>`,
    }
  },
}

/** A choice's tile and mark, without the <svg> around them. `rx` rounds the ground (and its rim);
 * `flat` draws a finished choice in its flat colours, for the small sizes. */
export function tileBody(c, rx = 0, flat = false) {
  if (!c.finish || flat) return `${square(rx, c.tile)}\n  ${MARK(c.ink)}`
  const f = FINISHES[c.finish](c, rx)
  return `<defs>${f.defs}</defs>\n  ${f.ground}\n  ${f.mark}`
}
/** The mark alone with its finish (no ground), for iOS's dark appearance. */
export const markBody = (c) => {
  if (!c.finish) return MARK(c.ink)
  const f = FINISHES[c.finish](c, 0)
  return `<defs>${f.defs}</defs>${f.mark}`
}
const svg = (c, rx, flat) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="512" height="512">\n  ${tileBody(c, rx, flat)}\n</svg>\n`

/** Every text file this writes, by its path from the repository's root. */
export function appIconFiles() {
  return {
    ...Object.fromEntries(COLOURWAYS.map((c) => [`web/public/icons/${c.id}.svg`, svg(c)])),
    // A browser tab draws its icon at 16 pixels: there each choice is its small cut.
    ...Object.fromEntries(COLOURWAYS.map((c) => [`web/public/icons/small/${c.id}.svg`, svg(c, 0, true)])),
    'web/public/icon.svg': svg(COLOURWAYS[0], ROUND),
    'web/public/favicon.svg': svg(COLOURWAYS[0], ROUND, true),
    'web/src/app-icons.json': `[\n${COLOURWAYS.map((c) => `  { "id": "${c.id}", "name": "${c.name}" }`).join(',\n')}\n]\n`,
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
  for (const [size, file] of Object.entries(PAGE_PNGS)) await sharp(Buffer.from(files['web/public/icon.svg'])).resize(Number(size), Number(size)).ensureAlpha().png().toFile(path.join(root, file))
}

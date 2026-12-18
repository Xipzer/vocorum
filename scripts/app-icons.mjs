// The app icon choices, drawn from one mark: `node scripts/app-icons.mjs` writes
// web/public/icons/<id>.svg and web/src/app-icons.json, and the page's own icon in the first
// colourway (web/public/icon.svg with its corners rounded, icon-192.png and icon-512.png painted
// from it). To change the logo, change MARK; to add a choice, add a colourway. Each tile is a
// full-bleed 48 square with no corners and no transparency (iOS and the browser mask it).
// tests/app-icons.test.ts fails while the files differ from what this draws.

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The original V. Round caps and join extend the centre line by half a stroke on every side.
export const MARK = (ink) => `<path d="M12 14 24 34 36 14" fill="none" stroke="${ink}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`
export const INK_BOX = { x: 9.75, y: 11.75, width: 28.5, height: 24.5 }

// In picker order; the first is the default. `tile` is a colour or a list of gradient stops.
export const COLOURWAYS = [
  { id: 'vocorum', name: 'Vocorum', tile: '#060608', ink: '#00d2ff' },
  { id: 'pink', name: 'Pink', tile: '#060608', ink: '#ff2e88' },
  { id: 'blurple', name: 'Blurple', tile: '#5865f2', ink: '#ffffff' },
  { id: 'cyan', name: 'Cyan', tile: '#00d2ff', ink: '#060608' },
  { id: 'paper', name: 'Paper', tile: '#f2f3f5', ink: '#060608' },
  { id: 'onyx', name: 'Onyx', tile: '#000000', ink: '#ffffff' },
]

// The page's own icon is not masked by anything, so its corners are cut here.
const ROUND = 10
const tile = (t, rx) =>
  typeof t === 'string'
    ? `<rect width="48" height="48"${rx ? ` rx="${rx}"` : ''} fill="${t}"/>`
    : `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">${t.map((c, i) => `<stop offset="${i / (t.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient></defs><rect width="48" height="48"${rx ? ` rx="${rx}"` : ''} fill="url(#g)"/>`
const svg = (c, rx) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="512" height="512">\n  ${tile(c.tile, rx)}\n  ${MARK(c.ink)}\n</svg>\n`

/** Every text file this writes, by its path from the repository's root. */
export function appIconFiles() {
  return {
    ...Object.fromEntries(COLOURWAYS.map((c) => [`web/public/icons/${c.id}.svg`, svg(c)])),
    'web/public/icon.svg': svg(COLOURWAYS[0], ROUND),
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

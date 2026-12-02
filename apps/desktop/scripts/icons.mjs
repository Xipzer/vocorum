// Regenerate the app, installer and tray icons from the PWA's Vocorum mark.
// `--tray` repaints only the tray icons.
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const web = path.resolve(import.meta.dirname, '../../../web/public')
const dest = path.resolve(import.meta.dirname, '../src-tauri/icons')
const svg = await fs.readFile(path.join(web, 'icon.svg'), 'utf8')
const paint = (source, size, file) => sharp(Buffer.from(source)).resize(size, size).ensureAlpha().png().toFile(file)

// The tray draws the mark's V alone at full size. The app icon's V sits inside its tile's margin
// (a quarter of the 48-unit square on each side); without the tile that margin left the tray a
// V little more than half its square. The view box crops to the V's own ink plus a 1/16 margin
// (1px at 16px). macOS draws a tray image 18pt tall, so the 44px images serve its 2x bar and
// Windows' 16-32px tray alike.
const v = svg.match(/<path[^>]*\/>/)[0]
const ink = { x: 12 - 2.25, width: 24 + 4.5, mid: 24 } // M12 14 24 34 36 14, stroke 4.5, round caps
const side = (ink.width * 16) / 14
const box = `${ink.mid - side / 2} ${ink.mid - side / 2} ${side} ${side}`
// The notification dot: the app's danger red, centred in the V's open mouth, 1px clear of the
// arms at 16px. Its distance to an arm's inner edge falls 0.5146 per unit lower down.
const cy = 17.5, gap = side / 16, r = 8.045 - 0.5146 * (cy - 14) - gap
const dot = `<circle cx="24" cy="${cy}" r="${r.toFixed(3)}" fill="#ff4d5e"/>`
const tray = (stroke, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="44" height="44">${v.replace(/stroke="#[\da-f]+"/i, `stroke="${stroke}"`)}${extra}</svg>`

// The app icon: the same V, white on a transparent ground, with the tray's 1/16 margin on each
// side (1.5px at 24, 3px at 48): Windows draws app icons to the edge of their box, as Discord's
// own mark does. The installers' .ico and .icns are written here from PNGs, without cargo. The web
// app's favicon and PWA icons keep the tile (a maskable icon needs its own ground).
const appIcon = (n) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${n}" height="${n}">${v.replace(/stroke="#[\da-f]+"/i, 'stroke="white"')}</svg>`
const png = (n) => sharp(Buffer.from(appIcon(n))).ensureAlpha().png().toBuffer()
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach(([n, data], i) => {
    const at = 6 + 16 * i
    head.writeUInt8(n % 256, at)
    head.writeUInt8(n % 256, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(data.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  return Buffer.concat([head, ...images.map(([, data]) => data)])
}
function icns(chunks) {
  const parts = chunks.map(([type, data]) => {
    const head = Buffer.alloc(8)
    head.write(type, 0, 'latin1')
    head.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([head, data])
  })
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'latin1')
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4)
  return Buffer.concat([head, ...parts])
}
if (!process.argv.includes('--tray')) {
  const at = Object.fromEntries(await Promise.all([16, 24, 32, 48, 64, 128, 256, 512, 1024].map(async (n) => [n, await png(n)])))
  for (const [file, n] of [['icon.png', 512], ['32x32.png', 32], ['128x128.png', 128], ['128x128@2x.png', 256]]) await fs.writeFile(path.join(dest, file), at[n])
  await fs.writeFile(path.join(dest, 'icon.ico'), ico([16, 24, 32, 48, 64, 256].map((n) => [n, at[n]])))
  // icp4/icp5 16 and 32, ic11-ic14 the 2x sizes, ic07-ic10 128 to 1024.
  await fs.writeFile(path.join(dest, 'icon.icns'), icns([['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]].map(([t, n]) => [t, at[n]])))
  for (const size of [192, 512]) await paint(svg, size, path.join(web, `icon-${size}.png`))
  // iPhone and iPad: the mark as the web app's tile has it, the V at half the width on the dark
  // ground. iOS cuts the corners itself, so the ground fills the square and the default image has
  // no alpha channel at all (a transparent one is refused). One 1024 image each; Xcode makes every
  // size. Dark: the V alone, since iOS lays its own dark ground under it. Tinted: grey levels
  // only, which iOS colours with the person's tint. The build copies this folder into the Xcode
  // project in place of the default icon that `tauri ios init` puts there.
  const ground = svg.match(/<rect[^>]*fill="(#[\da-f]+)"/i)[1]
  const ios = (inner) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="1024" height="1024">${inner}</svg>`)
  const set = path.join(dest, 'ios/AppIcon.appiconset')
  await fs.mkdir(set, { recursive: true })
  await sharp(ios(`<rect width="48" height="48" fill="${ground}"/>${v}`)).flatten({ background: ground }).removeAlpha().png().toFile(path.join(set, 'AppIcon.png'))
  await sharp(ios(v)).ensureAlpha().png().toFile(path.join(set, 'AppIcon-dark.png'))
  await sharp(ios(`<rect width="48" height="48" fill="black"/>${v.replace(/stroke="#[\da-f]+"/i, 'stroke="white"')}`)).flatten({ background: 'black' }).removeAlpha().toColourspace('b-w').png().toFile(path.join(set, 'AppIcon-tinted.png'))
  const image = (filename, value) => ({ ...(value ? { appearances: [{ appearance: 'luminosity', value }] } : {}), filename, idiom: 'universal', platform: 'ios', size: '1024x1024' })
  await fs.writeFile(path.join(set, 'Contents.json'), JSON.stringify({ images: [image('AppIcon.png'), image('AppIcon-dark.png', 'dark'), image('AppIcon-tinted.png', 'tinted')], info: { author: 'xcode', version: 1 } }, null, 2) + '\n')
}
// Windows: a white V. macOS: a template is only an alpha mask, and the system supplies the colour.
await paint(tray('white'), 44, path.join(dest, 'tray-windows.png'))
await paint(tray('black'), 44, path.join(dest, 'tray-template.png'))
// While something waits: the same V with a red dot. A template cannot carry colour, so macOS shows
// these as ordinary images: the white one on a dark menu bar, the black one on a light one.
await paint(tray('white', dot), 44, path.join(dest, 'tray-windows-dot.png'))
await paint(tray('black', dot), 44, path.join(dest, 'tray-light-dot.png'))

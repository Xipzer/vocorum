// Regenerate the app, installer and tray icons from the Vocorum mark (scripts/app-icons.mjs draws
// it: MARK is the mark in one colour, INK_BOX the box its ink fills in the 48-unit tile).
// `--tray` repaints only the tray icons.
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { COLOURWAYS, INK_BOX, MARK, iosLayers, markBody, pageIconSource, tileBody } from '../../../scripts/app-icons.mjs'

const web = path.resolve(import.meta.dirname, '../../../web/public')
const dest = path.resolve(import.meta.dirname, '../src-tauri/icons')
const paint = (source, size, file) => sharp(Buffer.from(source)).resize(size, size).ensureAlpha().png().toFile(file)

// A transparent icon crops the original tile to a one-pixel margin at 16px.
const MARGIN = INK_BOX.width * 16 / 14
const box = (side) => `${INK_BOX.x + (INK_BOX.width - side) / 2} ${INK_BOX.y + (INK_BOX.height - side) / 2} ${side} ${side}`
// The tray's dot in the opening of the V: a quarter of the picture wide, its middle on whole pixels, so it is as sharp
// as the size allows and stands a pixel or more from each arm.
const dot = (n, side) => `<circle cx="24" cy="${(INK_BOX.y + (INK_BOX.height - side) / 2 + Math.ceil(n * 5 / 16 - 0.5) * side / n).toFixed(3)}" r="${(side / 8).toFixed(3)}" fill="#f23f43"/>`
const alone = (ink, n, extra = '', side = MARGIN) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box(side)}" width="${n}" height="${n}">${MARK(ink)}${extra}</svg>`

// The app icon on Windows and Linux, as Discord's: the chosen tile cut to a circle, filling its box
// (the taskbar, the window, the installer and the Start menu). The default choice is icon.png, .ico and
// the sizes below; the others are alt/<id>.png. A Mac's .icns is the default tile with the Dock's
// margin (below). The installers' .ico and .icns are written here from PNGs, without cargo. The web
// app's favicon and PWA icons keep the tile (a maskable icon needs its own ground). The tray keeps
// the bare mark (at the end), as Discord's does.
// A V centred by its box looks too high in a circle, and one with its ends and foot equally far from the
// edge (3 units lower) too low. Of 1, 1.5 and 2 side by side, 2 looks centred.
const DROP = 2
const circleOf = (c, n) => circle(tileBody(c, 0, n <= 32, false, DROP), n)
const circle = (tile, n) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="${n}" height="${n}"><defs><clipPath id="round"><circle cx="24" cy="24" r="24"/></clipPath></defs><g clip-path="url(#round)">${tile}</g></svg>`
const png = (n) => sharp(Buffer.from(circleOf(COLOURWAYS[0], n))).ensureAlpha().png().toBuffer()
// A tile with its corners rounded as the Dock shows it, `inset` units of margin round it.
const rounded = (tile, n, inset) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-inset} ${-inset} ${48 + 2 * inset} ${48 + 2 * inset}" width="${n}" height="${n}"><defs><clipPath id="tile"><rect width="48" height="48" rx="10.8"/></clipPath></defs><g clip-path="url(#tile)">${tile}</g></svg>`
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
  const at = Object.fromEntries(await Promise.all([16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024].map(async (n) => [n, await png(n)])))
  for (const [file, n] of [['icon.png', 512], ['32x32.png', 32], ['128x128.png', 128], ['128x128@2x.png', 256]]) await fs.writeFile(path.join(dest, file), at[n])
  await fs.writeFile(path.join(dest, 'icon.ico'), ico([16, 20, 24, 32, 40, 48, 64, 256].map((n) => [n, at[n]])))
  // A Mac's icon is the default choice's tile with the margin Dock icons keep (macOS puts a bare mark
  // on a grey tile of its own). Up to 32 pixels it is the flat cut: a sheen there only blurs the mark.
  // icp4/icp5 16 and 32, ic11-ic14 the 2x sizes, ic07-ic10 128 to 1024.
  const first = COLOURWAYS[0]
  const dock = (n) => sharp(Buffer.from(rounded(tileBody(first, 0, n <= 32), n, (48 * (1024 / 824) - 48) / 2))).ensureAlpha().png().toBuffer()
  const mac = Object.fromEntries(await Promise.all([16, 32, 64, 128, 256, 512, 1024].map(async (n) => [n, await dock(n)])))
  await fs.writeFile(path.join(dest, 'icon.icns'), icns([['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]].map(([t, n]) => [t, mac[n]])))
  // The page's own icon (web/public/icon.svg, the first choice with its corners cut) as pictures,
  // painted from its filtered drawing (the files in web/public carry none: a browser blurs it).
  const page = pageIconSource()
  for (const size of [192, 512]) await paint(page, size, path.join(web, `icon-${size}.png`))
  // iPhone and iPad: the first choice's tile (web/public/icons/<id>.svg), the mark on its ground.
  // iOS cuts the corners itself, so the ground fills the square and the default image has no alpha
  // channel at all (a transparent one is refused). One 1024 image each; Xcode makes every size.
  // Dark: the mark alone, since iOS lays its own dark ground under it. Tinted: grey levels only,
  // which iOS colours with the person's tint. The build copies this folder into the Xcode project
  // in place of the default icon that `tauri ios init` puts there.
  const choices = JSON.parse(await fs.readFile(path.resolve(web, '../src/app-icons.json'), 'utf8'))
  // Painted from the filtered drawing; web/public/icons/<id>.svg is the same tile without the filter.
  const tileOf = async (id) => `\n  ${tileBody(COLOURWAYS.find((c) => c.id === id))}\n`
  const ios = (inner) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="1024" height="1024">${inner}</svg>`)
  const tinted = (file) => sharp(ios(`<rect width="48" height="48" fill="black"/>${MARK('white')}`)).flatten({ background: 'black' }).removeAlpha().toColourspace('b-w').png().toFile(file)
  const set = path.join(dest, 'ios/AppIcon.appiconset')
  await fs.mkdir(set, { recursive: true })
  await sharp(ios(await tileOf(choices[0].id))).flatten({ background: 'black' }).removeAlpha().png().toFile(path.join(set, 'AppIcon.png'))
  await sharp(ios(markBody(COLOURWAYS.find((c) => c.id === choices[0].id)))).ensureAlpha().png().toFile(path.join(set, 'AppIcon-dark.png'))
  await tinted(path.join(set, 'AppIcon-tinted.png'))
  const image = (filename, value) => ({ ...(value ? { appearances: [{ appearance: 'luminosity', value }] } : {}), filename, idiom: 'universal', platform: 'ios', size: '1024x1024' })
  await fs.writeFile(path.join(set, 'Contents.json'), JSON.stringify({ images: [image('AppIcon.png'), image('AppIcon-dark.png', 'dark'), image('AppIcon-tinted.png', 'tinted')], info: { author: 'xcode', version: 1 } }, null, 2) + '\n')
  // Icon choices (web/src/app-icons.json, in the picker's order; the first is the default, drawn above).
  // Every other one is its own tile, web/public/icons/<id>.svg (a full square, no corners cut):
  // - iPhone and iPad: an alternate icon set AppIcon-<id> (the build copies each into the Xcode project;
  //   the app switches by that name). No dark image, so a choice looks the same in both appearances;
  //   tinted is its mark in white on black, as the default's.
  // - Computers: the tile as a circle, for the taskbar and windows (alt/<id>.png), and on a Mac with
  //   its corners rounded and the margin Dock icons keep (alt/<id>-mac.png). The app shows it while it runs.
  // src/app_icons_list.rs is written from the same list, so the app knows the ids it was built with.
  for (const old of (await fs.readdir(path.join(dest, 'ios'))).filter((d) => d.startsWith('AppIcon-'))) await fs.rm(path.join(dest, 'ios', old), { recursive: true })
  await fs.rm(path.join(dest, 'alt'), { recursive: true, force: true })
  await fs.mkdir(path.join(dest, 'alt'), { recursive: true })
  const iosSet = async (id, tile) => {
    const alt = path.join(dest, `ios/AppIcon-${id}.appiconset`)
    await fs.mkdir(alt, { recursive: true })
    await sharp(ios(tile)).flatten({ background: 'black' }).removeAlpha().png().toFile(path.join(alt, `AppIcon-${id}.png`))
    await tinted(path.join(alt, `AppIcon-${id}-tinted.png`))
    await fs.writeFile(path.join(alt, 'Contents.json'), JSON.stringify({ images: [image(`AppIcon-${id}.png`), image(`AppIcon-${id}-tinted.png`, 'tinted')], info: { author: 'xcode', version: 1 } }, null, 2) + '\n')
  }
  // A choice taken out keeps its iOS set, drawn as its twin: iOS keeps the name of the icon a person
  // chose, so after the update the Home Screen shows the twin, with no notice and nothing to tap.
  const retired = JSON.parse(await fs.readFile(path.resolve(web, '../src/app-icons-retired.json'), 'utf8'))
  for (const [old, twin] of Object.entries(retired)) {
    if (!choices.some((c) => c.id === twin) || choices.some((c) => c.id === old)) throw new Error(`app-icons-retired.json: ${old} -> ${twin}`)
    await iosSet(old, await tileOf(twin))
  }
  for (const { id, only } of choices.slice(1)) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) throw new Error(`app-icons.json: bad id ${id}`)
    // Glass: AppIcon-<id>.icon, which iOS draws itself in every appearance. A file of the Xcode project, not of its
    // catalog, and with no set of the same name, for that would lose to it. No computer has it.
    if (only === 'ios') {
      for (const [file, text] of Object.entries(iosLayers(COLOURWAYS.find((c) => c.id === id)))) {
        const at = path.join(dest, `ios/AppIcon-${id}.icon`, file)
        await fs.mkdir(path.dirname(at), { recursive: true })
        await fs.writeFile(at, text)
      }
      continue
    }
    const tile = await tileOf(id)
    await iosSet(id, tile)
    await sharp(Buffer.from(circleOf(COLOURWAYS.find((c) => c.id === id), 256))).ensureAlpha().png().toFile(path.join(dest, 'alt', `${id}.png`))
    // A Dock icon's tile is 824 of its 1024 square.
    await sharp(Buffer.from(rounded(tile, 512, (48 * (1024 / 824) - 48) / 2))).ensureAlpha().png().toFile(path.join(dest, 'alt', `${id}-mac.png`))
  }
  // The names stand in the program as one text with a space between any two. As texts of their own the compiler
  // runs them together, and "dusk-satin" with its neighbour then reads like a key ("sk-...") to a scan for secrets.
  const every = choices.map(({ id }) => id), names = choices.filter((c) => !c.only).map(({ id }) => id), taken = Object.entries(retired).flat()
  const pictures = (suffix) => names.map((id, i) => i ? `Some(include_bytes!("../icons/alt/${id}${suffix}.png"))` : 'None').join(',\n    ')
  await fs.writeFile(
    path.resolve(dest, '../src/app_icons_list.rs'),
    `// Written by apps/desktop/scripts/icons.mjs from web/src/app-icons.json. Do not edit.

// The icon choices this app was built with; the first is the default. An iPhone and an iPad have more: iOS draws those.
#[cfg(target_os = "ios")]
pub const IDS: [&str; ${every.length}] = words("${every.join(' ')}");
#[cfg(not(target_os = "ios"))]
pub const IDS: [&str; ${names.length}] = words("${names.join(' ')}");

// Choices taken out (web/src/app-icons-retired.json), each followed by the one a device that kept it shows.
pub const RETIRED: [&str; ${taken.length}] = words("${taken.join(' ')}");

// Cut while compiling, so the program holds each list as one text: names side by side would read like a key.
const fn words<const N: usize>(text: &'static str) -> [&'static str; N] {
  let (mut out, mut rest, mut n) = ([""; N], text, 0);
  while n < N {
    let mut end = 0;
    while end < rest.len() && rest.as_bytes()[end] != b' ' {
      end += 1;
    }
    let (word, after) = rest.split_at(end);
    out[n] = word;
    rest = if after.is_empty() { after } else { after.split_at(1).1 };
    n += 1;
  }
  assert!(rest.is_empty());
  out
}

// A choice's picture for the taskbar or the Dock; none for the default, which is the app's own icon.
#[cfg(desktop)]
pub fn image(id: &str) -> Option<&'static [u8]> {
  #[cfg(target_os = "macos")]
  const PICTURES: [Option<&[u8]>; IDS.len()] = [
    ${pictures('-mac')},
  ];
  #[cfg(not(target_os = "macos"))]
  const PICTURES: [Option<&[u8]>; IDS.len()] = [
    ${pictures('')},
  ];
  IDS.iter().position(|known| *known == id).and_then(|at| PICTURES[at])
}
`,
  )
}
// The count waiting, over the taskbar button on Windows (the app's overlay icon): Discord's red badge,
// 1 to 9, and 10 for more ("9+"). Painted once here, so the app draws no text itself.
if (!process.argv.includes('--tray')) {
  await fs.rm(path.join(dest, 'badge'), { recursive: true, force: true })
  await fs.mkdir(path.join(dest, 'badge'), { recursive: true })
  for (let i = 1; i <= 10; i++) {
    const text = i > 9 ? '9+' : String(i)
    const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><circle cx="16" cy="16" r="16" fill="#f23f43"/><text x="16" y="16" dy="0.36em" text-anchor="middle" font-family="Segoe UI, DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="${i > 9 ? 15 : 20}" fill="#fff">${text}</text></svg>`
    await paint(badge, 32, path.join(dest, 'badge', `${i}.png`))
  }
}
const tray = (ink, waits, n, file, side = MARGIN) => paint(alone(ink, n, waits ? dot(n, side) : '', side), n, path.join(dest, file))
// Linux: a white mark. macOS: a template is only an alpha mask, and the system supplies the colour.
await tray('white', false, 44, 'tray-windows.png')
await tray('black', false, 44, 'tray-template.png')
// While something waits: the same mark with a red dot. A template cannot carry colour, so macOS shows
// these as ordinary images: the white one on a dark menu bar, the black one on a light one.
await tray('white', true, 44, 'tray-windows-dot.png')
await tray('black', true, 44, 'tray-light-dot.png')
// Windows draws a tray icon at one of these sizes, by the screen's scale (100 to 300 per cent): each is painted for
// itself, white for a dark taskbar and black for a light one. From edge to edge: with the margin it is 14 by 12 at 100
// per cent, less than the icons it stands beside (14 to 16 high), and Discord's is 16 wide too.
await fs.mkdir(path.join(dest, 'tray'), { recursive: true })
for (const ink of ['white', 'black']) for (const waits of [false, true]) {
  for (const n of [16, 20, 24, 28, 32, 40, 48]) await tray(ink, waits, n, `tray/${ink}${waits ? '-dot' : ''}-${n}.png`, INK_BOX.width)
}

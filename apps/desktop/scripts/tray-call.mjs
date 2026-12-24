// While a call runs the tray's dot is green: painted from the red ones in src-tauri/icons (icons.mjs), so its place and size
// are theirs. Run it after `icons.mjs --tray`.
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

const GREEN = [0x23, 0xa5, 0x5a]
const icons = path.resolve(import.meta.dirname, '../src-tauri/icons')
for (const file of await fs.readdir(icons, { recursive: true })) {
  if (!/(^|\/)(tray-windows|tray\/(white|black))-dot(-\d+)?\.png$/.test(file)) continue
  const { data, info } = await sharp(path.join(icons, file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  // The mark is white or black: only the dot has a colour, and its edge is all in the alpha.
  for (let i = 0; i < data.length; i += 4) if (data[i] - data[i + 1] > 40) data.set(GREEN, i)
  await sharp(data, { raw: info }).png().toFile(path.join(icons, file.replace('-dot', '-call')))
}

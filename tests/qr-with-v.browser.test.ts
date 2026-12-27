// A pairing link's QR code has our V in its middle. The stronger level gives back what that covers: read as a camera reads it
// (qr-reader.ts), from the page itself, also small, dim and held askew.
import sharp, { type Sharp } from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { qrMatrix } from '../src/qr.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { readPicture, readSquares } from './qr-reader.ts'

// The most a version holds in bytes, from the standard.
const HOLDS = { M: [14, 26, 42, 62, 84, 106, 122, 152, 180, 213], Q: [11, 20, 32, 46, 60, 74, 86, 108, 130, 151, 177, 203, 241] }
const words = (length: number) => Array.from({ length }, (_, i) => 'vocorum://pair?h=hub.example.test&fp='[i % 37] ?? String(i % 10)).join('')

test('both levels are read back at every size, and a version is full where the standard says', () => {
  for (const level of ['M', 'Q'] as const) HOLDS[level].forEach((most, i) => {
    for (const length of [most, most - 5]) {
      const read = readSquares(qrMatrix(words(length), { level }))
      expect(read, `${level} ${length}`).toMatchObject({ text: words(length), level, version: i + 1, mended: 0 })
    }
    if (HOLDS[level][i + 1]) expect(qrMatrix(words(most + 1), { level }).length).toBe((i + 2) * 4 + 17)
  })
  // Without a level it is as it was.
  expect(qrMatrix(words(100))).toEqual(qrMatrix(words(100), { level: 'M' }))
  expect(() => qrMatrix(words(214))).toThrow(/too long/)
})

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const FP = 'ab'.repeat(32)
const LINKS = {
  device: `http://hub.example.test:47080/?code=ABCDEFGHJK&h=hub.example.test&p=47443&fp=${FP}`,
  long: `http://a-long-name-of-a-computer.tail0a1b2c.example.test:47080/?code=ABCDEFGHJK&h=a-long-name-of-a-computer.tail0a1b2c.example.test&p=47443&fp=${FP}`,
  short: 'https://hub.example.test/#pair=ABCDEFGHJK',
}
for (const [size, scale] of [['desktop', 1], ['phone', 3]] as const) test.skipIf(!behaviour)(`Add a device: its code is read with the V in it, also small, dim and askew (${size})`, async () => {
  for (const [name, qr] of Object.entries(LINKS)) {
    const p = await f.page(size, { theme: 'dark' }, { scale })
    await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: 'a', places: 1, taken: [], code: 'ABC123', expires_at: Date.now() + 600_000, hub: { name: 'hub.example.test', short: 'desk' }, qr, app_link: null } }))
    // The card asks every two seconds whether it is still open, and takes one the hub does not know away.
    await p.route('**/client/codes/*', (r) => r.fulfill({ json: { id: 'a', until: Date.now() + 600_000, places: 1, taken: [], open: true } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea')
    await box.fill('/add-device Kitchen iPad')
    await box.press('Enter')
    const code = p.getByRole('img', { name: 'Pairing QR code' })
    await code.waitFor()
    await code.evaluate((el) => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))).then(() => el.scrollIntoView({ block: 'center' })))
    const looks = await code.evaluate((el) => {
      const own = el.getBoundingClientRect(), v = el.querySelector('.v-tile')!.getBoundingClientRect(), squares = Number(getComputedStyle(el).getPropertyValue('--squares'))
      return { square: own.width / squares, even: Math.abs(own.width - own.height), v: v.width / own.width, off: Math.hypot((v.left + v.right - own.left - own.right) / 2, (v.top + v.bottom - own.top - own.bottom) / 2) }
    })
    expect(looks.square, name).toBe(Math.round(looks.square))
    expect(looks.square, name).toBeGreaterThanOrEqual(3)
    expect(looks.even, name).toBeLessThan(0.5)
    expect(looks.off, name).toBeLessThan(0.5)
    expect(looks.v, name).toBeGreaterThan(0.13)
    const shot = await code.screenshot({ animations: 'disabled' })
    const read = async (picture: Sharp) => {
      const { data, info } = await picture.flatten({ background: '#111' }).greyscale().raw().toBuffer({ resolveWithObject: true })
      return readPicture({ data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height })
    }
    const plain = await read(sharp(shot))
    expect(plain, name).toMatchObject({ text: qr, level: 'Q' })
    // Half of what a block can put right is still there for a finger, a glare or a scratch.
    expect(plain.mended, `${name}: ${plain.mended} of ${plain.can}`).toBeLessThanOrEqual(plain.can / 2)
    const squares = looks.square ? Math.round((await code.evaluate((el) => el.getBoundingClientRect().width)) / looks.square) : 0
    const small = Math.round(squares * 2.5)
    expect((await read(sharp(shot).resize(small, small, { kernel: 'cubic' }))).text, `${name}, small`).toBe(qr)
    expect((await read(sharp(shot).linear(0.22, 6))).text, `${name}, dim`).toBe(qr)
    expect((await read(sharp(shot).rotate(17, { background: '#111' }).blur(looks.square * scale * 0.3).linear(0.4, 20))).text, `${name}, askew, dim and not sharp`).toBe(qr)
    await p.context().close()
  }
}, 120_000)

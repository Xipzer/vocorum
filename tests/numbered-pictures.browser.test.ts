// Pictures an agent uploads together come numbered, each in a gallery of its own. The viewer went no further than the
// one he pressed: it goes through all of the message now, never to what a cover hides.
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

const V2 = 1 << 15, COLOURS = ['#3a6ea5', '#a5523a', '#4f9a55', '#7a4fa0', '#a09a3a']
let f: Fold, sent: string
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  const { default: sharp } = await import('sharp')
  const files = await Promise.all(COLOURS.map(async (background, i) => new AttachmentBuilder(await sharp({ create: { width: 600 + i * 10, height: 400, channels: 3, background } }).png().toBuffer(), { name: `p${i + 1}.png` })))
  const one = (n: number, spoiler = false) => [{ type: 10, content: `-# ${n}. \`p${n}.png\`` }, { type: 12, items: [{ media: { url: `attachment://p${n}.png` }, spoiler }] }]
  // The third is covered by itself, the fourth by the box it is in.
  sent = (await f.demo.website.send({ flags: V2, files, components: [...one(1), ...one(2), ...one(3, true), { type: 17, spoiler: true, components: one(4) }, ...one(5)] } as never)).id
}, 120_000)
afterAll(async () => { await f?.stop() })

for (const [name, size, touch] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 402, height: 874 }, true], ['iPad', { width: 1194, height: 834 }, true]] as const)
  test.skipIf(!ready || !behaviour)(`${name}: from one numbered picture to the next, there and back`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    const press = (l: ReturnType<typeof p.locator>) => (touch ? l.tap() : l.click())
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const row = p.locator(`#m-${sent}`), viewer = p.locator('.lightbox')
      await row.getByRole('button', { name: 'Open p2.png' }).scrollIntoViewIfNeeded()
      await press(row.getByRole('button', { name: 'Open p2.png' }))
      const shown = () => viewer.evaluate((el) => [...el.querySelectorAll('img')].map((img) => img.alt || img.getAttribute('aria-label') || '').join())
      const src = () => viewer.locator('img').last().evaluate((el: HTMLImageElement) => /p\d\.png/.exec(decodeURIComponent(el.currentSrc || el.src))?.[0])
      await expect.poll(src, { message: await shown() }).toBe('p2.png')
      for (const [way, next] of [['Right', 'p5.png'], ['Left', 'p2.png'], ['Left', 'p1.png'], ['Right', 'p2.png']]) {
        await p.keyboard.press(`Arrow${way}`)
        await expect.poll(src).toBe(next)
      }
      await p.keyboard.press('ArrowRight')
      await expect.poll(src).toBe('p5.png')
      // Whose it is, and what every picture offers.
      expect(await viewer.locator('.lightbox-author').innerText()).toBe('Workstation')
      if (name === 'iPad') expect(await viewer.locator('.lightbox-react').count()).toBe(1)
      if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/numbered-${name}-${engine}.png` })
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      expect(await row.getByRole('button', { name: 'Show spoiler' }).count()).toBeGreaterThan(0)
      if (!touch) {
        await row.getByRole('button', { name: 'Open p2.png' }).click({ button: 'right' })
        await p.getByRole('menuitem', { name: 'Draw and Send Back' }).waitFor()
      }
    } finally { await p.context().close() }
  }, 60_000)

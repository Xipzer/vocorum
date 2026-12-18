import { afterAll, beforeAll, expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { engine, ready, shots, startFold, type Fold } from './fold-kit.ts'

let f: Fold, channel: string, row: string, expected: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Compare images' })
  const files = await Promise.all(['#6050bc', '#067567'].map(async (background, i) => ({
    name: `image-${i}.png`, attachment: await sharp({ create: { width: 490, height: 310, channels: 3, background } }).png().toBuffer(),
  })))
  channel = t.id
  row = (await t.send({ content: 'Originals', files })).id
  expected = createHash('sha256').update(files[1]!.attachment).digest('hex')
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const action of ['Copy Image', 'Copy Media Link']) test.skipIf(!ready)(`iOS: a delayed share fallback cannot take over a newer ${action}`, async () => {
  for (const theme of process.env['COPY_PAIRS'] ? ['vocorum', 'dark'] : ['vocorum']) {
    const p = await f.page('phone', { theme }, { ios: true, touch: true })
    const events: string[] = []
    p.on('pageerror', e => events.push(e.name))
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${channel}`)
      const images = p.locator(`#m-${row} .media-cell img`)
      await images.nth(1).waitFor()
      const box = p.locator('.composer textarea').first()
      await box.fill('Still writing'); await box.blur()
      // Hold only the first original. Even if the transport ignores cancellation,
      // a late result must never offer to share the wrong attachment.
      const probe = await p.evaluateHandle(() => {
        let release!: () => void
        const held = new Promise<void>(done => { release = done })
        const log = { release, started: 0, finished: 0, links: 0, copies: 0, shares: [] as string[] }
        const original = window.fetch
        window.fetch = async (...args) => {
          const url = new URL(args[0] instanceof Request ? args[0].url : String(args[0]), location.href)
          if (!url.pathname.endsWith('/image-0.png')) return original(...args)
          log.started++
          const r = await original(args[0], { ...args[1], signal: null })
          const blob = await r.blob()
          await held
          log.finished++
          return new Response(blob)
        }
        Object.defineProperty(navigator, 'clipboard', { value: {
          write: async () => { log.copies++; throw new DOMException('Refused', 'NotAllowedError') },
          writeText: async () => { log.links++ },
        } })
        Object.defineProperty(navigator, 'canShare', { value: () => true })
        Object.defineProperty(navigator, 'share', { value: async ({ files }: ShareData) => {
          const file = files![0]!
          const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
          log.shares.push(`${file.name}:${Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')}`)
        } })
        return log
      })
      const pick = async (index: number, label: string) => {
        await images.nth(index).click({ button: 'right' })
        const menu = p.locator('.media-menu .sheet-layer')
        await menu.locator('.sheet-item').filter({ hasText: label }).tap()
        await menu.waitFor({ state: 'detached' })
      }
      await pick(0, 'Copy Image')
      await p.waitForFunction(s => s.started > 0, probe)
      await pick(1, action)
      await p.waitForFunction(s => s.copies + s.links === 2, probe)
      await probe.evaluate(s => s.release())
      await p.waitForFunction(s => s.started === s.finished, probe)
      const retry = p.getByRole('button', { name: 'Open Share Sheet' })
      if (action === 'Copy Image') await retry.waitFor()
      else await p.locator('.copy-notice[role=status]').waitFor()
      await p.evaluate(async () => {
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
        await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
      })
      if (process.env['COPY_PAIRS']) await p.screenshot({ path: `${shots}/${process.env['COPY_PAIRS']}-${engine}-${theme}-${action.replaceAll(' ', '')}.png` })
      if (action === 'Copy Image') {
        await retry.tap()
        await p.waitForFunction(s => s.shares.length, probe)
        expect.soft(await probe.evaluate(s => s.shares)).toEqual([`image-1.png:${expected}`])
      } else {
        expect.soft(await retry.count()).toBe(0)
        expect(await probe.evaluate(s => s.shares)).toEqual([])
      }
      expect(await box.inputValue()).toBe('Still writing')
      expect(events).toEqual([])
    } finally { await p.context().close() }
  }
}, 60_000)

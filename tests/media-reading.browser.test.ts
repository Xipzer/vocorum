import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import sharp from 'sharp'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, channel: string, id: string, full: Buffer, tile: Buffer
const address = 'notes+test@example.invalid'
const alt = 'The river divides the two fields.'
const other = 'A second description, even if this image cannot load.'
const shots = process.env['READING_PAIRS']
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Captions' })
  channel = t.id
  id = (await t.send('Example')).id
  full = await sharp({ create: { width: 1080, height: 640, channels: 3, background: '#196a92' } }).png().toBuffer()
  tile = await sharp(full).resize(180).png().toBuffer()
}, 45_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum','dark']) for (const size of ['desktop','phone'] as const) {
  test.skipIf(!behaviour)(`descriptions, image actions and explicit email links have independent targets (${theme} ${size})`, async () => {
    const p = await f.page(size, { theme }, { ios: size === 'phone' })
    const opened: string[] = []
    p.on('popup', () => opened.push('popup'))
    p.on('download', () => opened.push('download'))
    const asset = (key: string, filename: string, description: string) => ({ id: key, filename, description, url: `/attachments/${key}/${filename}`, width:1080, height:640, content_type:'image/png', size:full.length })
    await p.route(`**/client/channels/${channel}/messages?*`, async r => {
      const json = await (await r.fetch()).json()
      const m = json.messages.find((m: { id: string }) => m.id === id)
      Object.assign(m, {
        content: `Contact <${address}> or \`<code@example.invalid>\`. [<label@example.invalid>](https://example.invalid/plain)\n<bad%0a@example.invalid> <abc@bad..invalid>`,
        attachments: [asset('41','map.png',alt),asset('42','unavailable.png',other),asset('43','SPOILER_private.png','Hidden detail')],
      })
      await r.fulfill({ json })
    })
    await p.route('**/attachments/**', r => {
      const u = new URL(r.request().url())
      if (u.pathname.includes('/42/')) return r.fulfill({ status:410 })
      return r.fulfill({ contentType:'image/png', body:u.searchParams.has('width') ? tile : full })
    })
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (s: string) => { document.documentElement.dataset.copied = s },
        write: async ([item]: ClipboardItem[]) => {
          const file = await item!.getType('image/png')
          document.documentElement.dataset.bytes = String(file.size)
        },
      } })
      window.open = () => { document.documentElement.dataset.opened = 'true'; return null }
      document.addEventListener('click', e => {
        if ((e.target as Element).closest('a')) { e.preventDefault(); document.documentElement.dataset.opened = 'true' }
      }, true)
    })
    const shot = async (label: string) => { if (shots) await p.screenshot({ path: path.join(shots, `${label}-${theme}-${size}.png`) }) }
    try {
      await f.go(p, `#/c/${channel}`)
      const row = p.locator(`#m-${id}`)
      const box = p.locator('.composer textarea').first()
      await box.fill('Keep this draft'); await box.blur()
      const first = row.locator('.media-cell').first(), failed = row.locator('.media-cell.failed')
      await failed.waitFor()
      const open = first.locator('.media-open')
      const more = first.getByRole('button', { name: 'Image actions' })
      if (size === 'desktop') await first.hover()
      await shot('tile')
      expect.soft(await open.getAttribute('aria-description')).toBe(alt)
      expect.soft(await failed.getByRole('button', { name:'Image description' }).count()).toBe(1)
      expect(await row.locator('[aria-description="Hidden detail"], [alt="Hidden detail"]').count()).toBe(0)
      if (await failed.locator('.alt-badge').count()) {
        await failed.locator('.alt-badge').click()
        expect(await p.locator('.alt-text').textContent()).toBe(other)
        await p.keyboard.press('Escape'); await p.locator('.alt-text').waitFor({ state:'detached' })
      }
      if (size === 'phone' && engine === 'chromium') {
        const finger = await p.context().newCDPSession(p)
        const r = (await failed.boundingBox())!
        await finger.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:r.x + r.width / 2, y:r.y + r.height / 2 }] })
        await p.locator('.media-menu .sheet-item').filter({ hasText: /^Copy Media Link$/ }).waitFor({ timeout: 3000 })
        await finger.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] })
        await p.keyboard.press('Escape'); await p.locator('.media-menu').waitFor({ state:'detached' })
        await finger.detach()
      }
      const mail = row.locator('a[href^="mailto:"]')
      expect.soft(await mail.evaluateAll(els => els.map(a => a.getAttribute('href')))).toEqual([`mailto:${address}`])
      expect(await row.locator('a a, code a').count()).toBe(0)
      if (await mail.count()) {
        await mail.first().click({ button:'right' })
        await p.locator('.sheet-item').filter({ hasText:/^Copy Link$/ }).click()
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset.copied)).toBe(`mailto:${address}`)
      }
      if (size === 'desktop') {
        expect.soft(await more.count()).toBe(1)
        if (await more.count()) {
          await p.mouse.move(0,0); await open.focus(); await p.keyboard.press('Tab')
          for (let i = 0; i < 2 && !(await more.evaluate(el => el === document.activeElement)); i++) await p.keyboard.press('Tab')
          expect(await more.evaluate(el => el === document.activeElement && getComputedStyle(el).opacity === '1')).toBe(true)
          await p.keyboard.press('Enter')
          await p.getByRole('menuitem', { name:'Copy Media Link' }).click()
          await expect.poll(() => p.evaluate(() => document.documentElement.dataset.copied)).toBe(`${f.origin}/attachments/41/map.png`)
          expect(await p.locator('.lightbox').count()).toBe(0)
        }
      }
      await open.click()
      const viewer = p.locator('.lightbox')
      await viewer.waitFor(); await shot('viewer')
      const copy = viewer.getByRole('button', { name: 'Copy Image' })
      expect.soft(await copy.count()).toBe(size === 'desktop' ? 1 : 0)
      if (await copy.count()) {
        await copy.press('Enter')
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset.bytes)).toBe(String(full.length))
        expect(await viewer.isVisible()).toBe(true)
        await p.evaluate(() => {
          navigator.clipboard.write = () => new Promise<void>(done => { Object.assign(window, { completeCopy: done }) })
        })
        await copy.click()
        await p.waitForFunction(() => 'completeCopy' in window)
        await viewer.getByRole('button', { name: 'Next' }).click()
        await viewer.locator('.lightbox-stage img[alt="A second description, even if this image cannot load."]').waitFor({ state:'attached' })
        await p.evaluate(async () => {
          ;(window as unknown as { completeCopy: () => void }).completeCopy()
          await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
        })
        expect(await p.locator('.copy-notice[role=status]').count()).toBe(0)
      }
      expect(await p.evaluate(() => document.documentElement.dataset.opened)).toBeUndefined()
      expect(opened).toEqual([])
      expect(await box.inputValue()).toBe('Keep this draft')
    } finally { await p.context().close() }
  })
}

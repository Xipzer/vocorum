import { snowflake } from '../src/config.ts'
// Read halfway down an already populated grid. Hold a neighbouring thumbnail
// through Back, rather than sleeping for images or for a second search.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import type { Locator } from 'playwright-core'
import sharp from 'sharp'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { pairedEvents } from './paired-events.ts'
import { searchServer } from './whole-server-search.ts'
import { wholeState } from './helpers.ts'

let f: Fold, png: Buffer
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#3467bd' } }).png().toBuffer()
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

// A button can be nominally 44px wide with its centre beyond the screen.
async function reachable(button: Locator) {
  expect(await button.evaluate(el => {
    const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
    return [0, -21, 21].every(d => el.contains(document.elementFromPoint(x + d, y)) && el.contains(document.elementFromPoint(x, y + d)))
  })).toBe(true)
}

// Every update brings one: the line is lost, and a new greeting comes. Neither says a word of what he may see.
for (const touch of [false, true]) test.skipIf(!behaviour)(`${touch ? 'phone' : 'computer'}: a picture opened from Media stays open while the hub restarts`, async () => {
  const sent = await f.demo.kimaki.send({ content: 'The gate from the north', files: [new AttachmentBuilder(png, { name: 'north-gate.png' })] })
  await f.hub.search.flush()
  const p = await f.page(touch ? 'phone' : 'desktop', {}, { touch, ios: touch })
  const press = (el: Locator) => touch ? el.tap() : el.click()
  try {
    const hub = await hubGap(f, p, touch)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (touch) await p.locator('.chat-header .chat-title').tap()
    else await p.keyboard.press('Control+f')
    await press(p.getByRole('tab', { name: 'Media', exact: true }))
    await press(p.locator('.search-media button').first())
    const viewer = p.getByRole('dialog', { name: 'north-gate.png' })
    await viewer.waitFor()
    expect(await hub.restart('.lightbox')).toEqual(['north-gate.png'])
    await press(viewer.getByRole('button', { name: 'Jump to message' }))
    await p.locator(`#m-${sent.id}.highlight`).waitFor()
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark']) for (const width of [320, 834, 1366]) {
  const touch = width < 1366
  for (const route of touch ? ['jump', 'last', 'channel page'] : ['jump', 'last']) {
    test.skipIf(!behaviour)(`Grid controls: ${route} at ${width}, ${theme}`, async () => {
      const p = await f.page({ width, height: width === 320 ? 568 : touch ? 1112 : 850 }, { theme }, { touch, ios: touch })
      if (engine === 'webkit') await pairedEvents(f, p)
      const press = (el: Locator) => touch ? el.tap() : el.click()
      const dest = f.demo.website.id, page = route === 'channel page'
      const { id } = await f.demo.website.send('Arrival at the far shore')
      const original = 'An-extended-original-name-for-this-picture.png'
      const requested: string[] = []
      try {
        await p.route('**/client/search?*', r => {
          const caption = new URL(r.request().url()).searchParams.get('q')?.startsWith('caption')
          const names = route === 'jump' ? [original, 'SPOILER_hidden.png'] : [original]
          const attachments = names.map((filename, i) => ({ id: String(441 + i), filename, url: `/attachments/${dest}/${id}/${filename}`,
            width: 600, height: 600, size: 1560102, content_type: 'image/png', description: i ? 'Private caption' : caption ? 'A boat' : undefined }))
          const channel = { id: dest, name: 'website', type: 0 }
          const author = { id: f.demo.bot.user!.id, username: 'Artist', bot: true }
          const message = { id, channel_id: dest, author, attachments, embeds: [], content: 'Arrival at the far shore', timestamp: new Date().toISOString() }
          return r.fulfill({ json: { total: 1, results: [{ channel, message, snippet: null }] } })
        })
        await p.route('**/attachments/**', r => {
          requested.push(new URL(r.request().url()).pathname)
          return r.fulfill({ contentType: 'image/png', body: png })
        })
        await f.go(p, page ? `#/c/${dest}` : `#/c/${f.demo.kimaki.id}`)
        const field = p.locator('.search-page-field input')
        if (page) await p.locator('.chat-header .chat-title').tap()
        else {
          if (touch) await searchServer(p)
          else await p.keyboard.press('Control+Shift+f')
          await field.fill('boats')
        }
        const media = p.getByRole('tab', { name: 'Media', exact: true })
        await press(media)
        const grid = p.locator('.search-media'), tile = grid.locator('button').first(), viewer = p.locator('.lightbox')
        await tile.focus()
        await p.keyboard.press('Enter')
        await viewer.waitFor()
        if (route !== 'jump') {
          f.hub.events.send('MESSAGE_DELETE', { id, channel_id: dest }, { channelId: dest })
          await f.hub.events.flush()
          await expect.poll(() => viewer.getAttribute('aria-label')).toBe('Media unavailable')
          expect(await viewer.locator('img, video, a').count()).toBe(0)
          await p.evaluate(() => history.back())
          await viewer.waitFor({ state: 'detached' })
          expect(await media.evaluate(el => el === document.activeElement)).toBe(true)
          expect(await media.getAttribute('aria-selected')).toBe('true')
          expect(await grid.locator('button').count()).toBe(0)
          await p.getByText(page ? 'No media' : 'No results', { exact: true }).waitFor()
          // Channel tabs have a single tab stop; arrows move within them.
          // The tablet's empty page has no controls after the tab strip. Both read in one order
          // (CHANNEL_TABS): Pins follows Media.
          await p.keyboard.press(page ? 'ArrowRight' : 'Tab')
          expect(await p.locator('.side-panel [role=tab]:focus').innerText()).toBe('Pins')
          return
        }
        for (const caption of [false, true]) {
          if (caption) {
            await field.fill('caption')
            await press(tile)
            await viewer.getByRole('button', { name: 'Image description' }).waitFor()
          }
          const download = viewer.getByRole('link', { name: 'Download' })
          const close = viewer.getByRole('button', { name: 'Close', exact: true })
          const jump = viewer.getByRole('button', { name: 'Jump to message' })
          if (width === 320) {
            for (const el of [download, close, jump]) await reachable(el)
            // Intercept the actual click rather than creating a download.
            await download.evaluate(el => el.addEventListener('click', e => {
              e.preventDefault()
              if (e.isTrusted) el.setAttribute('data-clicked', el.getAttribute('href')!)
            }, { once: true }))
            await download.tap()
            expect(await download.getAttribute('data-clicked')).toBe(`/attachments/${dest}/${id}/${original}`)
          }
          if (!caption) {
            if (touch) await close.tap()
            else await p.keyboard.press('Escape')
            await viewer.waitFor({ state: 'detached' })
            expect(await tile.evaluate(el => el === document.activeElement)).toBe(true)
          } else {
            const sameGrid = await grid.elementHandle()
            expect(await grid.locator('img').count()).toBe(1)
            expect(await grid.innerHTML()).not.toMatch(/SPOILER_hidden|Private caption/)
            await press(jump)
            await p.locator(`#m-${id}.highlight`).waitFor()
            await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${dest}`)
            expect(await viewer.count()).toBe(0)
            if (touch) {
              // A Search that covers the message (a phone's page, an iPad's form sheet over the
              // middle of the chat) goes as he jumps, and the message is what he sees.
              await p.locator('.search-panel').waitFor({ state: 'detached' })
              expect(await grid.count()).toBe(0)
              expect(await p.locator(`#m-${id}`).evaluate(el => {
                const r = el.getBoundingClientRect()
                return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height, 24) / 2))
              })).toBe(true)
            } else {
              // A wide search stays in its original side panel, beside the chat. No second grid.
              expect(await sameGrid.evaluate(el => document.querySelector('.search-media') === el)).toBe(true)
            }
            expect(requested.some(url => url.includes('SPOILER_hidden'))).toBe(false)
          }
        }
      } finally { await p.context().close() }
    }, 35_000)
  }
}

for (const theme of ['vocorum', 'dark']) for (const scope of ['channel', 'server', 'page']) {
  test.skipIf(!behaviour)(`Media grid: ${scope} selection and return during thumbnail completion, ${theme}`, async () => {
    const p = await f.page({ width: 360, height: 665 }, { theme }, { ios: true, touch: true })
    if (engine === 'webkit') await pairedEvents(f, p)
    const hold = Promise.withResolvers<void>()
    const channel = f.demo.kimaki.id, restricted = f.demo.website.id
    const firstId = BigInt(snowflake())
    const results = Array.from({ length: 24 }, (_, i) => {
      const id = String(firstId - BigInt(i))
      const other = scope === 'server' && i === 12
      const where = { id: other ? restricted : channel, name: other ? 'website' : 'kimaki', type: 0 }
      const attachments = [i * 2, i * 2 + 1].map(n => {
        const filename = `${n === 27 ? 'SPOILER_' : ''}sample-${n}.png`
        const url = `/attachments/${where.id}/${id}/${filename}`
        return { id: `${id}${n % 2}`, filename, url, proxy_url: url, width: 800, height: 800, size: png.length, content_type: 'image/png' }
      })
      const author = { id: f.demo.bot.user!.id, username: 'Helper', bot: true }
      return { channel: where, snippet: null, message: { id, channel_id: where.id, content: 'boats', author, attachments, embeds: [], timestamp: new Date(Date.now() - i * 1000).toISOString() } }
    })
    const searches: string[] = [], full: string[] = [], thumbs: string[] = []
    const grid = p.locator('.search-media'), viewer = p.locator('.lightbox')
    const tile = (n: number) => grid.locator(`button[aria-label^="sample-${n}.png,"]`)
    const field = p.locator('.search-page-field input')
    const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const anchor = () => tile(18).evaluate(el => el.getBoundingClientRect().top)
    try {
      await p.route('**/client/search?*', r => {
        searches.push(new URL(r.request().url()).searchParams.get('q')!)
        // Even an old index answer still containing the retired result must
        // not authorise it after the viewer's permissions change.
        return r.fulfill({ json: { total: results.length, results } })
      })
      await p.route('**/attachments/**', async r => {
        const u = new URL(r.request().url()), name = u.pathname.split('/').at(-1)!
        ;(u.search ? thumbs : full).push(name)
        if (u.search && ['sample-24.png', 'sample-26.png'].includes(name)) await hold.promise
        await r.fulfill({ body: png, contentType: 'image/png' }).catch(() => {})
      })
      await f.go(p, `#/c/${channel}`)
      if (scope === 'page') await p.locator('.chat-header .chat-title').tap()
      else {
        if (scope === 'server') await searchServer(p)
        else await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
        await field.fill('boats')
      }
      const media = p.getByRole('tab', { name: 'Media', exact: true })
      await media.tap()
      await tile(24).evaluate(el => el.scrollIntoView({ block: 'center' }))
      await expect.poll(() => thumbs.includes('sample-26.png')).toBe(true)
      const top = await anchor()
      expect(top).toBeGreaterThan(0)
      expect(top).toBeLessThan(665)
      const before = searches.length
      await tile(24).tap()
      await expect.poll(() => viewer.getAttribute('aria-label', { timeout: 1000 })).toBe('sample-24.png')
      await expect.poll(() => full).toEqual(['sample-24.png'])
      // Drop two complete grid lines before the active attachment. Its slot
      // changes; neither the selected content nor the visible anchor should.
      f.hub.events.send('MESSAGE_DELETE_BULK', { ids: results.slice(0, 3).map(r => r.message.id), channel_id: channel }, { channelId: channel })
      await f.hub.events.flush()
      await expect.poll(() => grid.locator('button').count()).toBe(42)
      expect(await viewer.getAttribute('aria-label')).toBe('sample-24.png')
      expect(Math.abs(await anchor() - top)).toBeLessThan(2)
      if (scope === 'server') {
        await p.route('**/client/state', async route => {
          const response = await wholeState(route), state = await response.json()
          if (!state.channels) return route.fulfill({ response })
          state.channels = state.channels.filter((c: { id: string }) => c.id !== restricted)
          await route.fulfill({ json: state })
        })
        f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.thread.guildId })
      } else {
        f.hub.events.send('MESSAGE_DELETE', { id: results[12]!.message.id, channel_id: channel }, { channelId: channel })
      }
      await f.hub.events.flush()
      await expect.poll(() => viewer.getAttribute('aria-label')).toBe('Media unavailable')
      expect(await viewer.locator('img,video,a').count()).toBe(0)
      expect(await tile(24).count()).toBe(0)
      await p.evaluate(() => history.back())
      await viewer.waitFor({ state: 'detached' })
      await tile(18).waitFor()
      expect(await media.getAttribute('aria-selected')).toBe('true')
      expect(Math.abs(await anchor() - top)).toBeLessThan(2)
      expect(await tile(26).locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(0)
      expect(searches.length - before).toBe(scope === 'server' ? 1 : 0)
      expect(searches.at(-1)).toBe(searches[before - 1])
      if (scope !== 'page') {
        expect(await field.inputValue()).toBe('boats')
        await field.focus()
        await p.keyboard.press('End')
        // Exercise actual typing without submitting a different search.
        await p.keyboard.type(' ')
        expect(await field.inputValue()).toBe('boats ')
        await p.keyboard.press('Backspace')
        expect(await field.inputValue()).toBe('boats')
      } else {
        await tile(26).focus()
        expect(await tile(26).evaluate(el => el === document.activeElement)).toBe(true)
      }
      hold.resolve()
      await expect.poll(() => tile(26).locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0)
      await frame()
      expect(Math.abs(await anchor() - top)).toBeLessThan(2)
      expect(searches.length - before).toBe(scope === 'server' ? 1 : 0)
      expect(await tile(24).count()).toBe(0)
      expect(await viewer.count()).toBe(0)
      expect(full).toEqual(['sample-24.png'])
      expect(thumbs).not.toContain('SPOILER_sample-27.png')
      expect(await p.locator('.message.highlight').count()).toBe(0)
      await tile(26).tap()
      await expect.poll(() => viewer.getAttribute('aria-label')).toBe('sample-26.png')
      expect(await viewer.getByRole('button', { name: 'Jump to message' }).count()).toBe(1)
    } finally {
      hold.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 40_000)
}

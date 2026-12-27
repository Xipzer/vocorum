// The Workspace on a slow and on a cut connection (R154): what comes is waited for with the mark, never white or empty, what
// cannot be read says so with Retry (a page asks again by itself, page-in-parts), and nothing is called gone before the lists were read.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold, work: ThreadChannel
const put = async (id: string, kind: string, type: string, body: string) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': kind, 'x-ws-title': id }, body })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Fence and gate' })
  const { default: sharp } = await import('sharp')
  const png = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#38761d' } }).png().toBuffer()
  await work.send({ content: 'Plan', files: [new AttachmentBuilder(png, { name: 'garden.png' })] })
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  await put('prices', 'doc', 'text/markdown', '# Prices')
  await put('board', 'html', 'text/html', '<!doctype html><title>Board</title><body style="background:#a61c00">Oak posts')
}, 120_000)
afterAll(async () => { await f?.stop() })

const LISTS = /\/client\/threads\/\d+\/workspace$/, FILES = /\/(attachments|w)\/\d+\//
/** Everything at `url` waits, or fails, until `free`. */
async function held(p: Page, url: RegExp) {
  let way: 'hold' | 'cut' | 'free' = 'hold'
  const waiting: Route[] = []
  await p.route(url, (r) => (way === 'free' ? r.fallback() : way === 'cut' ? r.abort() : void waiting.push(r)))
  const settle = (to: 'cut' | 'free') => async () => {
    way = to
    for (const r of waiting.splice(0)) await (to === 'cut' ? r.abort() : r.fallback()).catch(() => {})
  }
  return { cut: settle('cut'), free: settle('free') }
}
const open = async (size: 'desktop' | 'phone', url: RegExp, item?: string) => {
  const p = await f.page(size, { theme: 'dark' })
  const line = await held(p, url)
  await f.go(p, `#/c/${work.id}${item ? `?w=${item}` : ''}`)
  return { p, line, pop: p.locator('.workspace-pop') }
}
const waits = (p: Page, label: string) => p.locator('.workspace-pop').getByRole('status', { name: label }).waitFor()

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: a page has the mark until it is there; cut, it waits for the line and is not called lost, and comes by itself`, async () => {
    const { p, line, pop } = await open(size, FILES, 'board')
    await waits(p, 'Loading the page')
    expect(await pop.locator('.wsp-frame').evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
    await line.cut()
    await pop.locator('.wsp-coming', { hasText: 'Waiting for connection' }).waitFor()
    expect(await pop.getByRole('alert').count()).toBe(0)
    await line.free()
    await expect.poll(() => pop.locator('.wsp-arriving').evaluate((el) => [el.hasAttribute('data-waiting'), el.querySelectorAll('.page-waits').length]), { timeout: 20_000 }).toEqual([false, 0])
    await p.frameLocator('.wsp-frame').getByText('Oak posts').waitFor()
    await p.context().close()
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a picture has its room until it is there; cut, it waits for the line and is not called lost, and comes by itself`, async () => {
    const { p, line, pop } = await open(size, FILES, 'garden.png')
    const picture = pop.locator('img.look-image')
    await expect.poll(() => picture.evaluate((el) => el.getAnimations().every((a) => a.playState === 'finished') && getComputedStyle(el).visibility)).toBe('visible')
    const room = (await picture.boundingBox())!
    expect(room.width / room.height).toBeCloseTo(1.6, 1)
    await line.cut()
    await pop.locator('.wsp-coming', { hasText: 'Waiting for connection' }).waitFor()
    expect(await pop.getByRole('alert').count()).toBe(0)
    await line.free()
    await pop.locator('img.look-image:not([data-arriving])').waitFor()
    expect((await picture.boundingBox())!.height).toBeCloseTo(room.height, 0)
    await p.context().close()
  }, 60_000)
}

test.skipIf(!behaviour)('while the list is read nothing is called gone, and it opens on what the agent published, not on a picture from the chat', async () => {
  const linked = await open('desktop', LISTS, 'prices')
  await waits(linked.p, 'Loading the Workspace')
  expect(await linked.pop.innerText()).not.toContain('no longer')
  await linked.line.free()
  await linked.pop.getByRole('heading', { name: 'Prices' }).waitFor()
  await linked.p.context().close()

  const { p, line } = await open('desktop', LISTS)
  await p.locator('.chat-header [aria-label*="Workspace"]:visible').click()
  await waits(p, 'Loading the Workspace')
  await line.free()
  await p.frameLocator('.wsp-frame').getByText('Oak posts').waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('cut while the list is read, the pictures of the chat still open', async () => {
  const { p, line, pop } = await open('desktop', LISTS)
  await p.locator('.chat-header [aria-label*="Workspace"]:visible').click()
  await line.cut()
  await pop.locator('img.look-image:not([data-arriving])').waitFor()
  await p.context().close()
}, 60_000)

// WebKit here dies when a chat with a sound or a video opens.
for (const name of ['clip.webm', 'latch.wav']) {
  test.skipIf(!behaviour || engine === 'webkit')(`${name} that cannot be read says so with Retry, in place of its player`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name })
    await thread.send({ content: 'Here', files: [new AttachmentBuilder(Buffer.from('no film'), { name })] })
    const p = await f.page('desktop', { theme: 'dark' })
    // The hub's copy of a film cannot be asked for either.
    const line = await held(p, /\/(attachments|playable)\/\d+/)
    await line.cut()
    await f.go(p, `#/c/${thread.id}?w=${name}`)
    const pop = p.locator('.workspace-pop')
    await pop.getByRole('alert').getByText(name.endsWith('webm') ? "Couldn't play this video." : "Couldn't play this file.").waitFor()
    expect(await pop.locator('video, audio').count()).toBe(0)
    const asked = p.waitForRequest(FILES)
    await pop.getByRole('button', { name: 'Retry' }).click()
    await asked
    await p.context().close()
  }, 60_000)
}

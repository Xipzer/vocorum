// A chat he has left leaves nothing of itself in memory: not by a voice note never played (WebKit holds such a player, and
// all the rows around it, unless it gives up its file), nor by an observer that every table, folded line or picture shares,
// nor because his wheel turned over it last.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold, noted: string, other: string
const table = ['| Name | Count |', '| --- | --- |', '| One | 1 |', '| Two | 2 |'].join('\n')
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const make = async (name: string) => { const t = await f.demo.kimaki.threads.create({ name }); await t.send(table); return t }
  const a = await make('With a note')
  noted = a.id
  await a.send({ files: [{ attachment: Buffer.alloc(4000, 1), name: 'voice-message.ogg' }] })
  other = (await make('Another')).id
}, 60_000)
afterAll(async () => { await f?.stop() })

/** The demo's file is told as a voice note, as a phone sends one. */
const asNote = (p: Page) => p.route(`**/client/channels/${noted}/messages?*`, async (r) => {
  const json = await (await r.fetch()).json()
  for (const m of json.messages) if (m.attachments?.length) { m.flags = 1 << 13; Object.assign(m.attachments[0], { content_type: 'audio/ogg', duration_secs: 3, waveform: 'AAAA' }) }
  await r.fulfill({ json })
})
type W = { lists: Array<WeakRef<Element>> }
const go = async (p: Page, id: string, words: string) => {
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
  await p.locator('.messages table', { hasText: 'Two' }).first().waitFor()
  await p.locator('.chat-header', { hasText: words }).first().waitFor()
}

test.skipIf(!behaviour).each(['desktop', 'phone'] as const)('the rows of a chat he left are let go, on a %s', async (size) => {
  const p = await f.page(size)
  try {
    await asNote(p)
    await f.go(p, `#/c/${noted}`)
    await p.evaluate(() => { (window as unknown as { w: W }).w = { lists: [] } })
    for (let i = 0; i < 3; i++) {
      await go(p, noted, 'With a note')
      await p.locator('.voice-message audio').waitFor({ state: 'attached' })
      expect(await p.evaluate(() => {
        const list = document.querySelector('.messages.chat-history')!;
        (window as unknown as { w: W }).w.lists.push(new WeakRef(list))
        return list.querySelector('audio')!.hasAttribute('src')
      })).toBe(true)
      if (size === 'desktop') {
        await p.locator('.messages table').first().hover()
        await p.mouse.wheel(0, -200)
        await p.locator('.channel-list').first().hover()
      }
      await go(p, other, 'Another')
    }
    await expect.poll(async () => {
      await p.requestGC()
      return p.evaluate(() => (window as unknown as { w: W }).w.lists.filter((r) => r.deref() && !r.deref()!.isConnected).length)
    }, { timeout: 20_000 }).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a voice note gives up its file as its chat is left', async () => {
  const p = await f.page('desktop')
  try {
    await asNote(p)
    await f.go(p, `#/c/${noted}`)
    const player = await p.locator('.voice-message audio').elementHandle()
    expect(await player!.evaluate((el) => el.hasAttribute('src'))).toBe(true)
    await go(p, other, 'Another')
    expect(await player!.evaluate((el) => [el.isConnected, el.hasAttribute('src'), (el as HTMLAudioElement).networkState])).toEqual([false, false, 0])
  } finally { await p.context().close() }
}, 60_000)

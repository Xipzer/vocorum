// A notice tapped for a place that has gone: access withdrawn after the chat was read here, or the
// thread deleted. The tap opens no cached content and no other chat in its stead; drafts stay.
// A newer interface found meanwhile waits until the page is put away, then keeps the drafts too.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const hidden = new Set<string>()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const view = f.hub.access.view.bind(f.hub.access)
  vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
    const before = await view(user)
    if (user !== f.owner || !hidden.size) return before
    const channels = new Map(before.channels), listed = new Map(before.listed)
    for (const id of hidden) { channels.delete(id); listed.delete(id) }
    return { ...before, channels, listed }
  })
}, 60_000)
afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

const box = (p: Page) => p.locator('.app > .chat .composer textarea').first()
const tap = (p: Page, channel: string, message: string) => p.evaluate(([channel_id, message_id]) =>
  navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'notification-click', channel_id, message_id } })), [channel, message])
const seen = (p: Page) => p.evaluate(() => ({
  hash: location.hash.replace(/\d{15,}/g, 'ID'),
  unavailable: Boolean([...document.querySelectorAll('.empty')].find(e => /Channel unavailable/.test(e.textContent ?? ''))),
  text: document.querySelector('.app > .chat .messages')?.textContent ?? '',
}))
const dropSockets = () => { for (const s of (f.hub.events as unknown as { sockets: Map<{ terminate(): void }, unknown> }).sockets.keys()) s.terminate() }

test.skipIf(!behaviour)('a tap on a withdrawn or deleted destination shows nothing of it, drafts kept through a pending interface', async () => {
  const kept = await f.demo.kimaki.threads.create({ name: 'Withdrawn plans' })
  const keptMsg = await kept.send('Secret plan for the orchard')
  const gone = await f.demo.kimaki.threads.create({ name: 'Deleted notes' })
  const goneMsg = await gone.send('Notes that will be deleted')
  const home = f.demo.website.id
  const p = await f.page('phone', {}, { touch: true })
  let loads = 0
  p.on('load', () => loads++)
  let served = 0
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    for (const t of [kept, gone]) {
      await f.go(p, `#/c/${t.id}`)
      await p.locator('.messages .message').first().waitFor()
    }
    await box(p).fill('thought in the withdrawn thread')
    await f.go(p, `#/c/${home}`)
    await box(p).fill('website draft')
    await box(p).blur()

    hidden.add(kept.id)
    f.hub.events.send('ACCESS_CHANGED', { guild_id: kept.guildId }, { guildId: kept.guildId })
    await gone.delete()
    await expect.poll(() => p.locator(`.sidebar [data-nav="${kept.id}"], .sidebar [data-nav="${gone.id}"]`).count()).toBe(0)

    // A newer interface is served; the page learns it on reconnecting and, in use, keeps its build.
    await p.route(url => url.pathname === '/', route => {
      if (route.request().resourceType() !== 'fetch') return route.fallback()
      served++
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><script type="module" crossorigin src="/assets/index-next.js"></script>' })
    })
    loads = 0
    dropSockets()
    await expect.poll(() => served, { timeout: 15_000 }).toBeGreaterThan(0)
    await p.mouse.click(5, 400)
    await p.waitForTimeout(600)
    expect(loads).toBe(0)
    // Put away: it moves then, once, the draft kept.
    await p.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => loads, { timeout: 10_000 }).toBe(1)
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    await expect.poll(() => box(p).inputValue()).toBe('website draft')
    await p.waitForTimeout(800)
    expect(loads).toBe(1)

    const results: Record<string, unknown> = {}
    for (const [name, id, msg] of [['withdrawn', kept.id, keptMsg.id], ['deleted', gone.id, goneMsg.id]] as const) {
      await tap(p, id, msg)
      await p.waitForTimeout(1500)
      const s = await seen(p)
      results[name] = { hash: s.hash, unavailable: s.unavailable, leaked: /Secret plan|Notes that will/.test(s.text), other: s.text.length > 0 }
      // A deleted one is said, in the channel it stood in; of a withdrawn one nothing is.
      const said = await p.getByText('This thread was deleted today').count()
      expect.soft([s.unavailable, said], name).toEqual(name === 'deleted' ? [false, 1] : [true, 0])
      expect.soft(/Secret plan|Notes that will/.test(s.text), name).toBe(false)
      if (name === 'withdrawn') {
        expect.soft(s.text, name).toBe('')
        expect.soft(await p.locator('.app > .chat .composer textarea').count(), name).toBe(0)
      } else expect.soft(await p.evaluate(() => location.hash), name).toBe(`#/c/${gone.parentId}`)
      await p.evaluate(h => { location.hash = `#/c/${h}` }, home)
      await expect.poll(() => box(p).inputValue(), { message: name }).toBe('website draft')
    }
    // Cold: the notice opens a fresh page at the withdrawn place.
    await f.go(p, `?channel=${kept.id}&message=${keptMsg.id}#/c/${home}`)
    await p.waitForTimeout(1500)
    const cold = await seen(p)
    results['cold'] = { hash: cold.hash, unavailable: cold.unavailable, leaked: /Secret plan/.test(cold.text) }
    expect.soft(/Secret plan/.test(cold.text)).toBe(false)
    console.log('measure', engine, JSON.stringify(results), 'loads', loads)
    await p.evaluate(h => { location.hash = `#/c/${h}` }, home)
    await expect.poll(() => box(p).inputValue()).toBe('website draft')
  } finally { hidden.clear(); await p.context().close() }
}, 90_000)

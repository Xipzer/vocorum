// Search opened in a direct message: what is found there names the person, there is no tab for threads it cannot have, and
// a friend with a Vocorum of their own, of whom this hub does not know whether they are there, is not said to be offline.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, type Fold } from './fold-kit.ts'
import { side, type Side } from './connect-kit.ts'
import { pairedDevice } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders()
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>, robin: Side
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  f = await startFold()
  f.hub.options.config.connect = { relays: [relay.url] }
  f.hub.friends.program = async () => folders.dir
  await f.hub.friends.start()
  robin = await side('Robin', relay.url, folders.dir)
  const { link } = await robin.device.json('/client/friends/link', { method: 'POST', json: {} })
  await (await pairedDevice(f.hub)).json('/client/friends', { method: 'POST', json: { link } })
  await f.hub.api.postMessage(f.hub.byHand, f.hub.friends.all()[0]!.channel, { content: 'The harbour opens at nine' })
}, 120_000)
afterAll(async () => { await f?.stop(); await robin?.t.cleanup(); await relay?.stop(); folders.clean() })

test.skipIf(!behaviour).each(['phone', 'computer'] as const)('%s: it names the friend, has no threads and calls nobody offline', async (screen) => {
  const phone = screen === 'phone', p = await f.page(phone ? 'phone' : 'desktop', undefined, (phone ? { touch: true } : {}) as never)
  try {
    await f.go(p, `#/c/${f.hub.friends.all()[0]!.channel}`)
    await p.locator('.message', { hasText: 'The harbour opens at nine' }).waitFor()
    await p.keyboard.press('Control+f')
    const tabs = p.locator('.search-tabs').getByRole('tab')
    await tabs.first().waitFor()
    expect(await tabs.allInnerTexts()).toEqual([...(phone ? [] : ['Recent']), 'Members', 'Media', 'Pins', 'Links', 'Files'])
    if (phone) {
      await tabs.filter({ hasText: 'Members' }).tap()
      await p.locator('.member', { hasText: 'Robin' }).waitFor()
      expect(await p.locator('.search-head').allInnerTexts()).toEqual(['Online — 1', 'In a Vocorum of their own — 1'])
      await still(p, 'dm-search-members')
    }
    await p.locator('input[aria-label="Search messages"]').fill('harbour')
    if (phone) await tabs.filter({ hasText: 'Messages' }).tap()
    const where = p.locator('.result[data-result] .result-where').first()
    await where.waitFor()
    await expect.poll(async () => (await where.innerText()).trim()).toBe(phone ? '@Robin' : 'Robin')
    await still(p, `dm-search-${screen}`)
  } finally { await p.context().close() }
}, 60_000)

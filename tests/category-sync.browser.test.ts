import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`review, cancel, revoke, refuse and explicitly sync one channel: ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  p.setDefaultTimeout(4000)
  const guild = f.demo.website.guildId, client = await pairedDevice(f.hub, 'fixture')
  const create = (name: string, deny: bigint, parent_id?: string) => client.json(`/client/guilds/${guild}/channels`, {
    method: 'POST', json: { name, type: parent_id ? 0 : 4, parent_id, permission_overwrites: [{ id: guild, type: 0, deny: String(deny), allow: '0' }] },
  })
  const category = await create('Studio', P.SEND_MESSAGES), name = `plans-${theme}`
  const channel = await create(name, P.VIEW_CHANNEL, category.id)
  const button = (name: string) => p.locator('.settings-layer').getByRole('button', { name, exact: true })
  const review = button('Review permissions'), sync = p.getByRole('button', { name: 'Sync permissions', exact: true })
  const shots = process.env['HUB_SCREENSHOTS']
  const shot = async (step: string) => { if (shots) await p.screenshot({ path: `${shots}/${theme}-${step}.png` }) }
  const writes: string[][] = []
  const current = async () => (await f.hub.store.overwrites()).get(channel.id)
  const before = await current()
  try {
    await p.route(`**/client/channels/${channel.id}/category-sync`, async r => {
      if (r.request().method() === 'POST') {
        writes.push(Object.keys(r.request().postDataJSON()))
        if (writes.length === 1) return r.fulfill({ status: 403, json: { error: 'Missing permissions' } })
      }
      return r.fallback()
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    await button('Channels').click()
    await button(`Edit ${name}`).click()
    await button('Permissions').click()
    await review.click()
    await sync.waitFor()
    const group = p.locator('.confirm-card')
    expect(await group.innerText()).toContain('View Channels: Deny → Inherit')
    expect(await group.innerText()).toContain('Send Messages: Inherit → Deny')
    await shot('review')
    await group.getByText('Cancel', { exact: true }).click()
    await review.click()
    await sync.waitFor()
    const loaded = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await sync.waitFor({ state: 'detached' })
    await loaded
    expect(writes).toEqual([])
    await review.click()
    await sync.click()
    await p.getByText('You don’t have permission.', { exact: true }).waitFor()
    await shot('refused')
    expect(await current()).toEqual(before)
    expect(writes).toEqual([['revision']])
    // A card with more to read has the keyboard too: a new Enter answers it.
    await review.click()
    await sync.waitFor()
    await p.waitForTimeout(300)
    await p.keyboard.press('Enter')
    await p.getByText('Permissions match Studio.', { exact: false }).waitFor()
    await shot('matched')
    expect(writes).toEqual([['revision'], ['revision']])
    expect(await current()).toEqual((await f.hub.store.overwrites()).get(category.id))
  } finally { await p.context().close() }
}, 30_000)

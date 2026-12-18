import { expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

test.skipIf(!ready)('server Mark As Read stops at the submitted muted-child cutoff in both windows', async () => {
  const f = await startFold()
  const held = Promise.withResolvers<void>()
  try {
    const client = await pairedDevice(f.hub)
    const guild = f.demo.website.guild
    const category = await guild.channels.create({ name: 'Reports', type: 4 })
    const child = (name: string) => guild.channels.create({ name, type: 0, parent: category.id })
    const noise = await child('quiet-updates'), target = await child('quiet-mentions')
    const old = f.demo.website
    for (const c of [noise, target]) await client.json(`/client/notifications/${c.id}`, { method: 'PUT', json: { muted_until: Date.now() + 3600000 } })
    const a = await f.page('phone'), b = await f.page('desktop')
    const channel = (p: Page, id: string) => p.locator(`.sidebar .channel[data-nav="${id}"]`)
    const counts = (p: Page) => Promise.all([old, target, noise].map(async c => Number((await channel(p, c.id).locator('.badge').allTextContents()).join(''))))
    for (const p of [a,b]) {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (p === a) await a.getByRole('button', { name: 'Channels' }).first().tap()
      await channel(p, target.id).waitFor()
    }
    const first = await old.send(`<@${f.owner}> Earlier normal`)
    const cutoff = await target.send(`<@${f.owner}> Earlier muted`)
    const quiet = await noise.send('Earlier ordinary')
    await f.hub.search.flush()
    for (const p of [a,b]) await expect.poll(() => counts(p), { timeout: 4000 }).toEqual([1,1,0])
    const submitted = Promise.withResolvers<Record<string, string>>()
    await a.route('**/client/read', async route => {
      const read = route.request().postDataJSON().read
      if (read?.[target.id]) { submitted.resolve(read); await held.promise }
      await route.continue()
    })
    const icon = a.locator('.rail .rail-item:has(.rail-guild:not(.rail-home, .rail-dm, .rail-face))').first()
    const rect = (await icon.boundingBox())!
    const cdp = await a.context().newCDPSession(a)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x + rect.width/2, y: rect.y + rect.height/2 }] })
    await a.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await a.getByText('Mark As Read', { exact: true }).tap()
    expect(await submitted.promise).toMatchObject({ [old.id]: first.id, [target.id]: cutoff.id, [noise.id]: quiet.id })
    await expect.poll(() => counts(a)).toEqual([0,0,0])
    // Keep both muted children below the fold, without adding any more messages.
    await a.addStyleTag({ content: `.channel[data-nav="${noise.id}"] { margin-top: 1100px !important }` })
    await noise.send('New muted chatter')
    const late = await target.send(`<@${f.owner}> Late eligible mention`)
    await f.hub.search.flush()
    await expect.poll(() => counts(b)).toEqual([1,2,0])
    await expect.poll(() => counts(a)).toEqual([0,1,0])
    const response = a.waitForResponse(r => r.url().endsWith('/client/read') && !!r.request().postDataJSON().read?.[target.id])
    held.resolve()
    expect((await response).status()).toBe(204)
    await expect.poll(async () => (await counts(b))[0]).toBe(0)
    const state = await client.json('/client/state')
    expect(state.read[target.id]).toBe(cutoff.id)
    expect(state.mentions[target.id]).toBe(1)
    expect(state.mentions[old.id] ?? 0).toBe(0)
    expect(state.mentions[noise.id] ?? 0).toBe(0)
    expect.soft(await counts(a)).toEqual([0,1,0])
    await expect.poll(() => counts(b), { timeout: 1500 }).toEqual([0,1,0])
    await b.reload()
    await expect.poll(() => counts(b)).toEqual([0,1,0])
    expect(await channel(a, noise.id).evaluate(el => el.classList.contains('unread'))).toBe(false)
    await a.locator('.list-pill-dock.shown .list-pill.mentions').tap({ timeout: 3000 })
    await expect.poll(() => channel(a, target.id).evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
    })).toBe(true)
    await channel(a, target.id).tap()
    await a.locator(`#m-${late.id}`).waitFor()
    expect(new URL(a.url()).hash).toContain(target.id)
  } finally { held.resolve(); await f.stop() }
}, 40000)

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { P } from '../src/access.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

// WebKit ends the text of a box cut to its lines with a line break.
const shown = (all: string[]) => all.map((s) => s.trim())

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const paint = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
async function refresh(p: Page) {
  const state = p.waitForResponse('**/client/state')
  f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
  await (await state).finished()
  await paint(p)
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`regrant: the old service confirmation and reply cannot act on a replacement timer job, ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    const release = Promise.withResolvers<void>()
    const writes: string[] = []
    const unit = 'sample.timer', since = new Date().toISOString()
    const services = (name: string) => {
      const common = { description: name, since, threads: [], enabled: true, restarts: 0 }
      return [{ ...common, unit, kind: 'timer', status: 'waiting', runs: `${name}.service` },
        { ...common, unit: `${name}.service`, kind: 'service', status: 'stopped', timer: unit }]
    }
    let owner = true, subject = 'original'
    const panel = p.locator('.machines-panel')
    const run = panel.getByRole('button', { name: 'Run now', exact: true })
    const confirm = p.getByRole('alertdialog').getByRole('button', { name: 'Run now', exact: true })
    const replace = async (name: string) => {
      owner = false
      await refresh(p)
      expect(await confirm.count()).toBe(0)
      expect(await run.count()).toBe(0)
      subject = name
      owner = true
      await refresh(p)
      // Back as owner the panel comes back on its list, whose rows come with the services read after
      // the state: wait for the list or the job's page, not whatever has landed by now.
      await panel.locator('.service-row, .service-detail').first().waitFor()
      if (await panel.locator('.service-row').count()) await panel.locator('.service-row').first().click()
      await panel.locator('.service-desc', { hasText: name }).waitFor()
      expect(await run.isEnabled()).toBe(true)
      expect(await confirm.count()).toBe(0)
    }
    try {
      await rewriteState(p, s => ({ ...s, hub_owner: owner }))
      await p.route('**/client/services', r => r.fulfill({ json: { available: true, services: services(subject) } }))
      await p.route('**/client/services/**', async r => {
        const req = r.request()
        if (req.method() === 'GET') return r.fulfill({ json: { events: [] } })
        const name = subject
        writes.push(`${req.method()} ${new URL(req.url()).pathname}`)
        if (writes.length === 1) await release.promise
        await r.fulfill({ json: { services: services(name) } })
      })
      await f.go(p, `#/c/${f.demo.website.id}`)
      await openDashboardTab(p, 'Services')
      await panel.locator('.service-row').first().click()
      await run.click()
      await confirm.waitFor()
      await replace('middle')
      expect(writes).toEqual([])
      await run.click()
      await confirm.click()
      await expect.poll(() => writes).toEqual(['POST /client/services/middle.service/start'])
      await replace('current')
      await run.click()
      await confirm.waitFor()
      const reply = p.waitForResponse('**/client/services/middle.service/start')
      release.resolve()
      await (await reply).finished()
      await paint(p)
      expect(await panel.locator('.service-desc').innerText()).toBe('current')
      expect(await confirm.isVisible()).toBe(true)
      expect(writes).toHaveLength(1)
      await confirm.click()
      await expect.poll(() => writes).toEqual(['POST /client/services/middle.service/start', 'POST /client/services/current.service/start'])
      await confirm.waitFor({ state: 'detached' })
      expect(await panel.locator('.service-desc').innerText()).toBe('current')
    } finally { release.resolve(); await p.context().close() }
  }, 30_000)

  test.skipIf(!ready)(`regrant: late unpin in a restricted thread leaves the new pin and its neighbour alone, ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    const thread = await f.demo.website.threads.create({ name: 'Private review' })
    const original = await thread.send('Earlier pin'), next = await thread.send('Current pin')
    const url = `/client/channels/${thread.id}/pins`
    const release = Promise.withResolvers<void>()
    const writes: string[] = []
    let allowed = true, replaced = false
    const pin = (id: string, content: string) => ({ id, content, channel_id: thread.id, pinned: true, timestamp: new Date().toISOString(), author: { id: f.owner, username: 'Reader' }, attachments: [] })
    try {
      await rewriteState(p, s => ({ ...s, threads: s.threads.map(t => t.id === thread.id && !allowed ? { ...t, permissions: String(P.VIEW_CHANNEL) } : t) }))
      await p.route(`**${url}`, r => !allowed ? r.fulfill({ status: 403, json: { error: 'Private pins unavailable' } }) :
        r.fulfill({ json: { messages: replaced ? [pin(original.id, 'Reinstated pin'), pin(next.id, 'New subject')] : [pin(original.id, 'Earlier pin')] } }))
      await p.route(`**${url}/*`, async r => {
        writes.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`)
        if (writes.length === 1) await release.promise
        await r.fulfill({ status: 204 })
      })
      await f.go(p, `#/c/${thread.id}`)
      await p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
      const rows = p.locator('.pins-panel .pin')
      const unpin = (text: string) => rows.filter({ hasText: text }).getByRole('button', { name: 'Unpin' })
      await unpin('Earlier pin').click()
      await expect.poll(() => writes).toEqual([`DELETE ${url}/${original.id}`])
      allowed = false
      await refresh(p)
      expect(await rows.count()).toBe(0)
      allowed = replaced = true
      await refresh(p)
      await unpin('New subject').waitFor()
      const reply = p.waitForResponse(`**${url}/${original.id}`)
      release.resolve()
      await (await reply).finished()
      await paint(p)
      expect(await rows.locator('.pin-text').allInnerTexts().then(shown)).toEqual(['Reinstated pin', 'New subject'])
      expect(writes).toHaveLength(1)
      await unpin('New subject').click()
      await expect.poll(() => rows.locator('.pin-text').allInnerTexts().then(shown)).toEqual(['Reinstated pin'])
      expect(writes).toEqual([`DELETE ${url}/${original.id}`, `DELETE ${url}/${next.id}`])
    } finally { release.resolve(); await p.context().close() }
  }, 30_000)
}

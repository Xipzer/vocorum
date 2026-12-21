// Observe the request at the hub and its effect in storage. A disappearing row alone
// cannot distinguish Undo, a remount and an irreversible delete.
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const requests = new Map<string, number[]>()
const unconditional = new Set<string>()
const denied = new Set<string>()
const refuse = new Set<string>()
const editBeforeDelete = new Set<string>()
const changedText = 'Edited between the final read and the delete'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const handle = f.hub.api.handle.bind(f.hub.api)
  f.hub.api.handle = async (req, res, path) => {
    const route = /^\/client\/channels\/\d+\/messages\/(\d+)(\/delete-if-unchanged)?$/.exec(path)
    const id = route?.[1]
    if (id && req.method === 'DELETE') unconditional.add(id)
    if (id && (req.method === 'DELETE' || (req.method === 'POST' && route?.[2]))) {
      requests.get(id)?.push(Date.now())
      // Change the row in storage after the client's last read. No socket
      // event: recovery must also work when the client missed that update.
      if (editBeforeDelete.delete(id)) await f.hub.twin.prisma.message.update({
        where: { id }, data: { content: changedText, editedTimestamp: new Date() },
      })
      if (refuse.has(id)) {
        res.writeHead(403, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: 'You can only delete your own messages' }))
      }
    }
    return handle(req, res, path)
  }
  const access = f.hub.access.channel.bind(f.hub.access)
  f.hub.access.channel = async (user, channel) => denied.has(channel) ? 274877973504n : access(user, channel)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function fixture() {
  const thread = await f.demo.kimaki.threads.create({ name: 'Undo deletion' })
  const neighbour = await thread.send('Neighbour')
  const first = await thread.send('First message')
  const second = await thread.send('Second message')
  const p = await f.page('desktop')
  for (const m of [first, second, neighbour]) requests.set(m.id, [])
  const row = (m = first) => p.locator(`#m-${m.id}`)
  const undo = (m = first) => row(m).getByRole('button', { name: 'Undo', exact: true })
  const present = async (m = first) => !!await f.hub.twin.prisma.message.findUnique({ where: { id: m.id } })
  const calls = (m = first) => requests.get(m.id)!
  const away = async () => {
    await p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).first().click()
    await row().waitFor({ state: 'detached' })
  }
  const back = () => p.evaluate(id => { location.hash = `#/c/${id}` }, thread.id)
  await p.addInitScript(() => {
    document.addEventListener('click', e => {
      if ((e.target as Element).closest('.message-actions.shift [aria-label="Delete Message"]')) {
        document.body.dataset.deleteClick = String(Date.now())
      }
    }, true)
  })
  let last = 0
  const start = async (m = first) => {
    await row(m).hover()
    await row(m).locator('.message-actions').waitFor()
    await p.keyboard.down('Shift')
    await row(m).locator('.message-actions.shift').getByRole('button', { name: 'Delete Message' }).click()
    await p.keyboard.up('Shift')
    await undo(m).waitFor()
    last = await p.evaluate(() => Number(document.body.dataset.deleteClick))
    return last
  }
  const deadline = () => delay(Math.max(0, last + 5400 - Date.now()))
  const close = async () => {
    denied.delete(thread.id)
    refuse.delete(second.id)
    editBeforeDelete.delete(first.id)
    await p.context().close()
    for (const m of [first, second, neighbour]) expect(unconditional.has(m.id)).toBe(false)
    expect(calls(neighbour)).toEqual([])
    expect(await present(neighbour)).toBe(true)
  }
  return { p, thread, first, second, neighbour, row, start, away, back, undo, calls, present, deadline, close,
    open: () => f.go(p, `#/c/${thread.id}`) }
}

for (const missing of ['feature', 'original revision', 'guarded endpoint', 'valid acknowledgement']) {
  test.skipIf(!behaviour)(`missing ${missing} never downgrades Shift Delete`, async () => {
    const x = await fixture()
    const { p, thread, first } = x
    const original = `/client/channels/${thread.id}/messages/${first.id}`
    let writes = 0
    try {
      if (missing === 'feature') await p.route('**/client/state', async r => {
        const response = await r.fetch(), state = await response.json()
        state.features = state.features?.filter((name: string) => name !== 'delete-if-unchanged')
        await r.fulfill({ response, json: state })
      })
      if (missing === 'original revision') await p.route(`**/client/channels/${thread.id}/messages?*`, async r => {
        const response = await r.fetch(), page = await response.json()
        for (const row of page.messages) if (row.id === first.id) delete row.delete_revision
        await r.fulfill({ response, json: page })
      })
      await p.route(`**${original}/delete-if-unchanged`, async r => {
        writes++
        await r.fulfill({ status: missing === 'valid acknowledgement' ? 200 : 404, json: {} })
      })
      await x.open()
      if (missing === 'feature' || missing === 'original revision') {
        await x.row().hover()
        await x.row().locator('.message-actions').waitFor()
        await p.keyboard.down('Shift')
        await x.row().locator('.message-actions.shift').getByRole('button', { name: 'Delete Message' }).click()
        await p.keyboard.up('Shift')
        await p.getByText('Shift Delete isn’t available for this message.', { exact: true }).waitFor({ timeout: 2500 })
        expect(await x.undo().count()).toBe(0)
        expect(writes).toBe(0)
      } else {
        await x.start()
        await x.away()
        await p.getByRole('alert').getByText('Couldn’t delete the message.').waitFor({ timeout: 9000 })
        await x.back()
        expect(writes).toBe(1)
      }
      await x.row().getByText('First message').waitFor()
      expect(x.calls()).toEqual([])
      expect(await x.present()).toBe(true)
    } finally { await x.close() }
  }, 30_000)
}

test.skipIf(!behaviour)('an edit between the last read and delete survives and reports the conflict in another chat', async () => {
  const x = await fixture()
  try {
    let displayed = '', matched = false
    const path = `**/client/channels/${x.thread.id}/messages`
    await x.p.route(`${path}?*`, async r => {
      const response = await r.fetch(), page = await response.json()
      displayed ||= page.messages.find((m: { id: string }) => m.id === x.first.id)?.delete_revision
      await r.fulfill({ response, json: page })
    })
    await x.p.route(`${path}/${x.first.id}/delete-if-unchanged`, async r => {
      const request = r.request(), body = request.postDataJSON()
      matched = request.method() === 'POST' && !!displayed && Object.keys(body).length === 1 && body.expected_revision === displayed
      await r.continue()
    })
    await x.open()
    editBeforeDelete.add(x.first.id)
    const at = await x.start()
    await x.away()
    await expect.poll(() => x.calls().length, { timeout: 9000 }).toBe(1)
    await x.deadline()
    expect(x.calls()[0]! - at).toBeGreaterThanOrEqual(5000)
    const stored = await f.hub.twin.prisma.message.findUnique({ where: { id: x.first.id } })
    expect(stored?.content).toBe(changedText)
    expect(matched).toBe(true)
    await x.p.getByRole('alert').getByText('The message changed. It wasn’t deleted.').waitFor()
    await x.back()
    await x.row().getByText(changedText).waitFor()
    expect(x.calls()).toHaveLength(1)
  } finally { await x.close() }
}, 30_000)

test.skipIf(!behaviour)('a delayed conflict refresh cannot replace a newer live edit', async () => {
  const x = await fixture()
  const { p, thread, first } = x
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  try {
    await x.open()
    editBeforeDelete.add(first.id)
    let refreshing = false
    await p.route(`**/client/channels/${thread.id}/messages/${first.id}`, async r => {
      if (r.request().method() !== 'GET') return r.fallback()
      const response = await r.fetch()
      if (x.calls().length) {
        refreshing = true
        await held
      }
      await r.fulfill({ response })
    })
    await x.start()
    await expect.poll(() => refreshing, { timeout: 9000 }).toBe(true)
    await first.edit('Newer live edit')
    await x.row().getByText('Newer live edit').waitFor()
    const done = p.waitForResponse(r => r.url().endsWith(`/messages/${first.id}`) && r.request().method() === 'GET')
    release()
    await (await done).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await x.row().getByText('Newer live edit').isVisible()).toBe(true)
    expect(x.calls()).toHaveLength(1)
    expect(await x.present()).toBe(true)
  } finally { release(); await x.close() }
}, 30_000)

test.skipIf(!behaviour)('a delayed check cannot delete after pagehide or consume a replacement Undo', async () => {
  const x = await fixture()
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  try {
    await x.open()
    await x.start()
    let checking = false
    await x.p.route(`**/client/channels/${x.thread.id}`, async r => {
      const response = await r.fetch()
      checking = true
      await held
      await r.fulfill({ response })
    })
    await expect.poll(() => checking, { timeout: 8000 }).toBe(true)
    await x.p.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await x.row().getByText('First message').waitFor()
    await x.start()
    release()
    await x.undo().click()
    await x.deadline()
    expect(x.calls()).toEqual([])
    expect(await x.present()).toBe(true)
  } finally { release(); await x.close() }
}, 30_000)

test.skipIf(!behaviour)('Select Messages keeps Undo usable on the pending row, outside the selection', async () => {
  const x = await fixture()
  try {
    await x.open()
    await x.start()
    const other = x.row(x.neighbour)
    await other.hover()
    await other.getByRole('button', { name: 'More', exact: true }).click()
    await x.p.getByRole('menuitem', { name: 'Select Messages', exact: true }).click()
    await x.p.locator('.pick-row.picked').first().waitFor()
    await x.undo().click({ timeout: 2000 })
    await x.deadline()
    expect(x.calls()).toEqual([])
    expect(await x.present()).toBe(true)
    expect(await x.p.locator('.pick-row.picked').count()).toBe(1)
  } finally { await x.close() }
}, 30_000)

test.skipIf(!behaviour)('switching away and back keeps independent deadlines and deletes exactly once', async () => {
  const x = await fixture()
  try {
    await x.open()
    const at = await x.start()
    await x.start(x.second)
    await x.away()
    await x.back()
    await x.undo(x.second).click({ timeout: 2500 })
    expect(x.calls()).toEqual([])
    await x.away()
    await expect.poll(() => x.present(), { timeout: 9000 }).toBe(false)
    expect(x.calls()).toHaveLength(1)
    expect(x.calls()[0]! - at).toBeGreaterThanOrEqual(5000)
    expect(x.calls(x.second)).toEqual([])
    expect(await x.present(x.second)).toBe(true)
  } finally { await x.close() }
}, 30_000)

test.skipIf(!behaviour)('Undo is reachable in another chat and a refused delete is reported there', async () => {
  const x = await fixture()
  try {
    await x.open()
    await x.start()
    await x.away()
    await x.p.getByRole('button', { name: 'Undo', exact: true }).click({ timeout: 2000 })
    await x.back()
    await x.row().getByText('First message').waitFor()
    const at = await x.start(x.second)
    refuse.add(x.second.id)
    await x.away()
    await x.p.getByText('You can only delete your own messages', { exact: true }).waitFor({ timeout: 9000 })
    expect(x.calls()).toEqual([])
    expect(x.calls(x.second)).toHaveLength(1)
    expect(x.calls(x.second)[0]! - at).toBeGreaterThanOrEqual(5000)
    await x.back()
    await x.row(x.second).getByText('Second message').waitFor()
    expect(await x.present(x.second)).toBe(true)
  } finally { await x.close() }
}, 30_000)

for (const change of ['pagehide', 'persisted pagehide', 'tab close', 'reload', 'viewer', 'revoke and regrant', 'edit', 'held access check', 'unannounced revocation', 'unannounced edit'] as const) {
  test.skipIf(!behaviour)(`pending delete is cancelled on ${change}`, async () => {
    const x = await fixture()
    const { p, thread } = x
    let release: (() => void) | undefined
    try {
      let refresh = 0, switching = false
      const pending = new Promise<void>(done => { release = done })
      if (['held access check', 'viewer', 'revoke and regrant'].includes(change)) await p.route('**/client/state', async r => {
        const response = await r.fetch(), state = await response.json()
        if (switching && response.ok() && state.threads) {
          refresh++
          if (change === 'held access check') { await pending; return r.abort().catch(() => {}) }
          if (change === 'viewer') { state.me.id = '909'; state.hub_owner = false }
          if (change === 'revoke and regrant') for (const c of state.threads) if (c.id === thread.id) c.permissions = denied.has(thread.id) ? '274877973504' : '274877981696'
        }
        await r.fulfill({ response, json: state })
      })
      await x.open()
      await x.start()
      if (change === 'tab close') {
        // Playwright WebKit leaves the page open with runBeforeUnload. The
        // reload case also exercises a real navigation in both engines.
        await p.close({ runBeforeUnload: engine === 'chromium' })
        await expect.poll(() => p.isClosed()).toBe(true)
      } else if (change === 'reload') {
        await p.reload()
      } else if (change === 'pagehide' || change === 'persisted pagehide') {
        await p.evaluate(persisted => {
          for (let i = 0; i < 2; i++) window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }))
          if (persisted) window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }))
        }, change === 'persisted pagehide')
      } else if (change === 'edit') {
        await x.first.edit('Edited meanwhile')
      } else if (change === 'unannounced revocation') {
        denied.add(thread.id)
      } else if (change === 'unannounced edit') {
        await f.hub.twin.prisma.message.update({ where: { id: x.first.id }, data: { content: 'Edited without a live update' } })
      } else {
        switching = true
        if (change === 'revoke and regrant') denied.add(thread.id)
        f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
        await expect.poll(() => refresh).toBeGreaterThan(0)
        if (change === 'viewer') await expect.poll(() => p.evaluate(() => localStorage.getItem('input:active')?.endsWith(':909'))).toBe(true)
        if (change === 'revoke and regrant') {
          const other = x.row(x.neighbour)
          // Restoring the target changes the neighbour's position. Hover it
          // again after each layout change and require the actual Shift bar.
          const canDelete = async () => {
            await other.hover()
            await p.keyboard.down('Shift')
            const bar = other.locator('.message-actions.shift')
            if (!await bar.isVisible()) return null
            return bar.getByRole('button', { name: 'Delete Message' }).isVisible()
          }
          await expect.poll(canDelete, { timeout: 2500 }).toBe(false)
          denied.delete(thread.id)
          f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
          await expect.poll(canDelete, { timeout: 2500 }).toBe(true)
          await p.keyboard.up('Shift')
        }
      }
      await x.deadline()
      expect(x.calls()).toEqual([])
      expect(await x.present()).toBe(true)
      if (!p.isClosed() && change !== 'viewer' && change !== 'held access check') {
        const expected = change === 'edit' ? 'Edited meanwhile' : change === 'unannounced edit' ? 'Edited without a live update' : 'First message'
        await x.row().getByText(expected).waitFor()
      }
    } finally { release?.(); await x.close() }
  }, 30_000)
}

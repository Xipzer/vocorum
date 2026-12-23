import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 40_000)
afterAll(async () => { await f?.stop() })

for (const change of ['expiry', 'used', 'replacement', 'owner loss', 'in-flight share'] as const) {
  test.skipIf(!behaviour)(`Inbox approved invitation: ${change}`, async () => {
    const p = await f.page('desktop', { theme: change === 'expiry' ? 'dark' : 'vocorum' })
    try {
      const now = Date.now()
      await p.clock.install({ time: now })
      const expires = now + 60_000
      const invite = { user: { username: 'demo' }, code: 'example-marker', expires_at: expires, pairing: 'ready' }
      const request = { id: 'approved-test', kind: 'invite', origin: 'fixture', reason: 'Invitation test', summary: 'Invite a reader',
        route: `/client/guilds/${f.demo.kimaki.guildId}/invites`, status: 'approved', created_at: now, decided_at: now, expires_at: expires, result: invite }
      let owner = true, refresh!: () => void, update!: (result: object) => void
      await rewriteState(p, state => ({ ...state, hub_owner: owner }))
      await p.route('**/client/requests', route => route.fulfill({ json: { requests: [request] } }))
      await p.routeWebSocket('**/client/events', ws => {
        let seq = 0
        refresh = () => ws.send(JSON.stringify({ t: 'HELLO', s: seq, d: {} }))
        update = result => ws.send(JSON.stringify({ t: 'REQUEST_UPDATE', s: ++seq, d: { ...request, result } }))
        refresh()
      })
      await p.addInitScript(() => {
        let calls = 0
        const record = () => { document.body.dataset.actions = String(++calls) }
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => record() } })
        Object.defineProperty(navigator, 'share', { value: async () => {
          record()
          return new Promise<void>((_, reject) => { Object.assign(window, { rejectShare: () => reject(new Error('Test failure')) }) })
        } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.inbox-button').click()
      const card = p.locator('.request-card .settings-code')
      if (!await card.isVisible()) await p.getByRole('tab', { name: /Requests/ }).first().click({ timeout: 2500 })
      await card.waitFor({ timeout: 3000 })
      const copy = card.getByRole('button', { name: 'Copy link' })
      await copy.click()
      expect(await p.locator('body').getAttribute('data-actions')).toBe('1')
      if (change === 'in-flight share') await card.getByRole('button', { name: 'Share invite' }).click()
      if (change === 'owner loss') { owner = false; refresh() }
      else if (change === 'used') update({ ...invite, code: null, pairing: 'used' })
      else if (change === 'replacement') {
        update({ ...invite, code: 'other-marker' })
        await expect.poll(() => card.locator('code').textContent()).toBe('other-marker')
        await copy.click()
        expect(await p.locator('body').getAttribute('data-actions')).toBe('2')
        return
      } else await p.clock.fastForward(65_000)
      if (change === 'in-flight share') {
        await p.evaluate(() => (window as unknown as { rejectShare(): void }).rejectShare())
        await p.waitForTimeout(100)
        expect.soft(await p.getByText(/Could not share the invite/).count()).toBe(0)
      }
      await expect.poll(() => card.count(), { timeout: 2000 }).toBe(0)
      expect(await p.locator('body').getAttribute('data-actions')).toBe(change === 'in-flight share' ? '2' : '1')
    } finally { await p.context().close() }
  }, 15_000)
}

test.skipIf(!behaviour)('a request that runs out while its card is open has nothing left to press', async () => {
  const p = await f.page('desktop', {})
  try {
    const now = Date.now()
    await p.clock.install({ time: now })
    const request = { id: 'late-request', kind: 'remove', origin: 'fixture', reason: '', summary: 'Remove a reader', status: 'pending', created_at: now, expires_at: now + 60_000, decided_at: null, result: null }
    await rewriteState(p, state => ({ ...state, hub_owner: true }))
    await p.route('**/client/requests', route => route.fulfill({ json: { requests: [request] } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').click()
    const card = p.locator('.request-card')
    if (!await card.isVisible()) await p.getByRole('tab', { name: /For you/ }).first().click({ timeout: 2500 })
    await card.getByRole('button', { name: 'Approve' }).waitFor({ timeout: 3000 })
    await p.clock.fastForward(61_000)
    await expect.poll(() => card.getByRole('button', { name: /Approve|Deny/ }).count(), { timeout: 2000 }).toBe(0)
    if (await card.count()) expect(await card.textContent()).toContain('Expired')
  } finally { await p.context().close() }
}, 15_000)

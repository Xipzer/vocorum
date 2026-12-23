// What the hub refuses everyone in that place, or him by his rights, is not offered first and refused after: slash
// commands in a direct message (agents take none), without the right to use them, one for administrators alone; and
// the terminal of a machine, which is the hub owner's.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const offered = async (p: Page) => {
  const box = p.locator('.composer textarea').first()
  await box.fill('/')
  await p.waitForTimeout(600)
  const names = await p.locator('.slash-item:not(.vocorum) .slash-name').allTextContents()
  await box.fill('')
  return names
}
const DM = '990000000000000001'

test.skipIf(!behaviour)('slash commands are offered where the hub takes them from him', async () => {
  const writes = String(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | P.SEND_MESSAGES)
  for (const [name, patch, there] of [
    ['a channel', {}, true],
    ['without the right', { permissions: writes }, false],
    ['a direct message', { type: 1, name: null, guild_id: undefined, recipients: [{ id: DM, username: 'sam' }], permissions: undefined }, false],
  ] as const) {
    const p = await f.page('desktop')
    try {
      await rewriteState(p, (state) => ({ ...state, channels: state.channels.map((c) => c.id === f.demo.website.id ? { ...c, ...patch } : c) }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.composer textarea').first().waitFor()
      expect((await offered(p)).some((n) => n.includes('abort')), name).toBe(there)
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!behaviour)('a command for administrators alone is offered to them alone', async () => {
  const some = String(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | P.SEND_MESSAGES | P.USE_APPLICATION_COMMANDS)
  for (const admin of [true, false]) {
    const p = await f.page('desktop')
    try {
      await rewriteState(p, (state) => ({
        ...state,
        channels: state.channels.map((c) => c.id === f.demo.website.id && !admin ? { ...c, permissions: some } : c),
        guildCommands: Object.fromEntries(Object.entries(state.guildCommands).map(([id, list]) => [id, list.map((c) => c.name === 'abort' ? { ...c, default_member_permissions: '0' } : c)])),
      }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.composer textarea').first().waitFor()
      const names = await offered(p)
      expect(names.length).toBeGreaterThan(0)
      expect(names.some((n) => n.includes('abort'))).toBe(admin)
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!behaviour)('a machine card has its terminal for the hub owner alone', async () => {
  for (const owner of [true, false]) {
    const p = await f.page('desktop')
    try {
      await rewriteState(p, (state) => ({ ...state, hub_owner: owner, features: [...state.features, 'terminal'] }))
      await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', running: 1, waiting: 0, failed: 0, online: true }], sessions: [] } }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.machines-button').click()
      await p.locator('.db-machine').first().waitFor()
      expect(await p.locator('.db-machine').getByRole('button', { name: /^Terminal/ }).count() > 0).toBe(owner)
    } finally { await p.context().close() }
  }
}, 60_000)

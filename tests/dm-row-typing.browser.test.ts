import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { memberDevice, pairedDevice, rewriteState, shownTexts } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let peer: Awaited<ReturnType<typeof memberDevice>>
let dm: string, other: string, otherUser: string, machine: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'messages')
  peer = await memberDevice(f.hub, 'robin')
  otherUser = (await memberDevice(f.hub, 'drew')).userId
  const open = async (json: Record<string, string>) => (await owner.json('/client/dms', { method: 'POST', json })).id
  machine = await open({ machine: 'workstation' })
  dm = await open({ user_id: peer.userId })
  other = await open({ user_id: otherUser })
  await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'First note' } })
  await owner.json(`/client/channels/${other}/messages`, { method: 'POST', json: { content: 'Another note' } })
}, 60_000)
afterAll(async () => { await f?.stop() })

// A WebKit bridge from the previous case can still be closing.
function windowWatches() {
  const previous = new Set(f.hub.events.connections())
  return () => f.hub.events.connections().find(c => !previous.has(c) && c.userId === f.owner)?.typing
}

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`Messages: only the other person types on their visible row, ${size}, ${theme}`, async () => {
    const p = await f.page(size, { theme })
    try {
      const events = await pairedEvents(f, p)
      const row = p.locator(`.dm-row[data-nav="${dm}"]`)
      const dots = row.locator('.presence.typing')
      const watches = windowWatches()
      const typing = (channel_id: string, user_id: string, expires_in_ms = 10_000) =>
        events.send(JSON.stringify({ t: 'TYPING_START', d: { channel_id, user_id, expires_in_ms } }))
      await f.go(p, `#/c/${other}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await row.waitFor()
      await expect.poll(() => watches()?.has(other)).toBe(true)
      await expect.poll(() => watches()?.has(dm)).toBe(true)
      expect(watches()?.has(machine)).toBe(false)
      const geometry = () => row.evaluate(el => [el.clientHeight, el.querySelector('.channel-name')!.getBoundingClientRect().left])
      const before = await geometry()
      const labels = row.locator('.channel-name, .dm-ago, .dm-last')
      const text = await shownTexts(labels)
      await typing(dm, f.owner)
      await typing(dm, otherUser)
      await typing(machine, peer.userId)
      await typing(other, peer.userId)
      await typing(dm, peer.userId, 1300)
      await dots.waitFor()
      expect(await p.locator('.dm-list .presence.typing').count()).toBe(1)
      expect(await shownTexts(labels)).toEqual(text)
      expect(await geometry()).toEqual(before)
      expect(await dots.locator('b').count()).toBe(3)
      await dots.waitFor({ state: 'detached', timeout: 4000 })
      await row.locator('.presence').waitFor()
      if (size === 'phone') {
        await p.locator('.dm-find').tap()
        await p.getByRole('textbox', { name: 'Find a conversation' }).fill('drew')
        await expect.poll(() => watches()?.has(dm)).toBe(false)
        await p.locator('.dm-cancel').tap()
        await expect.poll(() => watches()?.has(dm)).toBe(true)
        expect(await dots.count()).toBe(0)
      }
      await typing(dm, peer.userId)
      await dots.waitFor()
      await peer.device.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'A reply' } })
      await dots.waitFor({ state: 'detached', timeout: 3000 })
      if (size === 'phone') await expect.poll(() => row.locator('.dm-last').innerText()).toContain('A reply')
    } finally { await p.context().close() }
  }, 45_000)
}

test.skipIf(!behaviour)('a long DM list follows the visible rows and keeps the open chat watched', async () => {
  const p = await f.page({ width: 1440, height: 740 })
  try {
    await pairedEvents(f, p)
    await rewriteState(p, state => ({ ...state, private_channels: [...(state.private_channels ?? []),
      ...Array.from({ length: 50 }, (_, i) => ({ id: String(81000 + i), type: 1, recipients: [{ id: String(71000 + i), username: `garden${i}` }] })),
    ] }))
    const watches = windowWatches()
    await f.go(p, `#/c/${other}`)
    const scroll = (id: string) => p.locator(`.dm-row[data-nav="${id}"]`).evaluate(el => el.scrollIntoView({ block: 'center' }))
    for (const [id, away] of [['81049', '81000'], ['81000', '81049'], ['81049', '81000']] as const) {
      await scroll(id)
      await expect.poll(() => watches()?.has(id) && !watches()?.has(away)).toBe(true)
      expect(watches()?.has(other)).toBe(true)
      expect(watches()!.size).toBeLessThanOrEqual(20)
    }
  } finally { await p.context().close() }
}, 45_000)

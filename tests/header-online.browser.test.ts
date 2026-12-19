// A phone's chat header, as Discord's iPhone app: the topic under the name where the channel has
// one; where it has none, "● N Online", counted as the member list counts. A computer shows neither
// count.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold

test.skipIf(!ready)('phone app: a muted parent is never offered as a local unmute', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Planning' })
  const p = await f.page('phone', {}, { ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const parent = f.demo.kimaki.id
    const mute = (until: number | null) => p.evaluate(async ({ parent, until }) => (await fetch(`/client/notifications/${parent}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted_until: until }) })).ok, { parent, until })
    expect(await mute(Date.now() + 3_600_000)).toBe(true)
    await p.reload()
    await p.locator('.chat-title').tap()
    await p.locator('.channel-page-acts').getByRole('button', { name: 'Notifications' }).tap()
    const settings = p.getByRole('menuitem', { name: /^Notification Settings/ })
    await settings.waitFor()
    if (stage) {
      for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await p.locator('.sheet-layer.phone .sheet').last().screenshot({ path: `${shots}/mute-${stage}-${theme}.png`, animations: 'disabled' })
      }
    }
    expect(await settings.innerText()).toContain('Channel muted')
    await p.getByRole('menuitem', { name: 'For 15 minutes', exact: true }).tap()
    await expect.poll(() => p.evaluate(async id => (await (await fetch('/client/notifications')).json()).settings[id]?.muted_until ?? 0, thread.id)).toBeGreaterThan(Date.now())
    await p.locator('.channel-page-acts').getByRole('button', { name: 'Notifications' }).tap()
    await p.getByRole('menuitem', { name: /^Unmute Thread/ }).tap()
    await expect.poll(() => p.evaluate(async id => (await (await fetch('/client/notifications')).json()).settings[id]?.muted_until ?? 0, thread.id)).toBe(0)
    expect(await p.evaluate(async id => (await (await fetch('/client/notifications')).json()).settings[id]?.muted_until, parent)).toBeGreaterThan(Date.now())
    await mute(null)
  } finally { await p.context().close() }
}, 60_000)

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: no topic, "N Online" as the member list counts; a topic stays the sub-line', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sub = p.locator('.chat-header .chat-sub')
    await sub.first().waitFor()
    const said = await p.locator('.chat-header .sub-online').innerText()
    expect(said).toMatch(/^\d+ Online$/)
    await p.locator('.chat-header .sub-online .presence.online').waitFor()
    // The member list's own count of who is online.
    // The channel's page opens on its Members.
    await p.locator('.chat-title').tap()
    // A presence update can land between reading the header and opening Members. Compare
    // both in one frame, after the list mounts, rather than comparing different snapshots.
    await p.locator('.side-panel .member').first().waitFor()
    const [online, listed] = await p.evaluate(() => [
      parseInt(document.querySelector('.chat-header .sub-online')!.textContent!, 10),
      document.querySelectorAll('.side-panel .member:not(.away)').length,
    ])
    expect(online).toBe(listed)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .sub-topic').waitFor()
    expect(await p.locator('.chat-header .sub-online').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: no Online count in the header', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').waitFor()
    await p.waitForTimeout(300)
    expect(await p.locator('.chat-header .sub-online').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent).length)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone app: a busy thread keeps its parent, and the bell offers durations then unmute', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Check the release' })
  await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: 'Review the release.' })
  await thread.sendTyping()
  await f.hub.sessions.recompute(thread.id)
  const p = await f.page('phone', {}, { ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat').getByText(/is working/).first().waitFor()
    expect(await p.locator('.chat-header .chat-sub').innerText()).toBe('kimaki')
    const bell = p.locator('.channel-page-acts').getByRole('button', { name: 'Notifications' })
    await p.locator('.chat-title').tap()
    await bell.tap()
    await p.getByRole('menuitem', { name: 'For 1 hour', exact: true }).tap()
    const muted = () => p.evaluate(async id => (await (await fetch('/client/notifications')).json()).settings[id]?.muted_until ?? 0, thread.id)
    await expect.poll(muted).toBeGreaterThan(Date.now() + 59 * 60_000)
    await bell.tap()
    await p.getByRole('menuitem', { name: /^Unmute Thread/ }).tap()
    await expect.poll(muted).toBe(0)
    await bell.tap()
    await p.getByRole('menuitem', { name: /^Notification Settings/ }).tap()
    await p.getByRole('menuitemradio', { name: 'Nothing' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

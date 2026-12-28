// A call with a friend who has a Vocorum of their own (docs/connect.md, "A call"), as its page shows it: called, answered,
// muted, declined, hung up, and what stands there when their hub is gone or too old.
import fs from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { CALLS } from '../src/connect-calls.ts'
import { atRest, engine, ready, soundless, startFold, still, type Fold } from './fold-kit.ts'
import { side, type Side } from './connect-kit.ts'
import { waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders(), was = { ...CALLS }
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>, robin: Side, chat = ''
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  f = await startFold({ args: engine === 'webkit' ? [] : ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  f.hub.options.config.connect = { relays: [relay.url] }
  f.hub.friends.program = async () => folders.dir
  await f.hub.friends.start()
  await f.hub.twin.prisma.user.update({ where: { id: f.owner }, data: { globalName: 'Alex' } })
  robin = await side('Robin', relay.url, folders.dir)
  const { link } = await robin.device.json('/client/friends/link', { method: 'POST', json: {} })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  chat = (await p.evaluate(async (link) => (await fetch('/client/friends', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) })).json(), link)).channel_id
  await p.context().close()
  await robin.say('Do you have a minute?')
}, 120_000)
afterAll(async () => { Object.assign(CALLS, was); await f?.stop(); await robin?.t.cleanup(); await relay?.stop(); folders.clean() })

/** Robin's own window, as far as a call needs one. */
async function answers() {
  const ws = new WebSocket(`ws://127.0.0.1:${robin.hub.port}/client/voice?channel=${robin.friend().channel}`, { headers: { origin: robin.device.origin, cookie: robin.device.cookie!, 'tailscale-user-login': robin.device.tailscaleLogin } })
  await new Promise<void>((ok, no) => { ws.once('open', () => ok()); ws.once('error', no) })
  return { state: (self_mute: boolean) => ws.send(JSON.stringify({ op: 'state', self_mute, self_deaf: false })), leaves: () => ws.close() }
}
const rings = () => robin.hub.dmCalls.rings(robin.friend().channel, robin.me)
const people = () => robin.hub.dmCalls.for(robin.me)[0]?.people ?? []
const decline = () => robin.device.fetch(`/client/channels/${robin.friend().channel}/call/decline`, { method: 'POST' })

test.skipIf(!ready).each(['phone', 'desktop'] as const)('on a %s: a friend is called, answers, is muted, hangs up, says no, and is gone in the middle', async (size) => {
  const phone = size === 'phone', p: Page = await f.page(size, { theme: 'dark' }, { touch: phone })
  await p.context().route('**/voice-worklet.js', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/voice-worklet.js'), 'utf8') }))
  await soundless(p.context())
  const button = (name: string) => p.getByRole('button', { name, exact: true }).last()
  const press = async (name: string) => { await (phone ? button(name).tap() : button(name).click()) }
  const shot = async (what: string) => { await atRest(p); await still(p, `${size}-friend-call-${what}`) }
  let gone = false
  const tile = p.locator('.voice-tile').filter({ hasText: 'Robin' })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.getByText('Do you have a minute?').first().waitFor()
    await press('Start Voice Call')
    await waitFor(rings)
    await tile.waitFor()
    await shot('calls')
    const r = await answers()
    await expect.poll(() => p.locator('.voice-tile.ringing').count()).toBe(0)
    expect(await p.locator('.voice-tile').count()).toBe(2)
    await shot('both')
    r.state(true)
    await tile.locator('.voice-flag').first().waitFor()
    r.state(false)
    await expect.poll(() => tile.locator('.voice-flag').count()).toBe(0)
    // A browser of this test without a microphone is muted from the start.
    if (engine !== 'webkit') {
      await press('Mute')
      await expect.poll(() => people().find((x) => x.user_id !== robin.me)?.self_mute).toBe(true)
    }
    await press('Leave call')
    await waitFor(() => people().length === 1)
    r.leaves()
    await waitFor(() => people().length === 0)
    await p.getByText('started a call that lasted').last().waitFor()

    // No.
    await press('Start Voice Call')
    await waitFor(rings)
    expect((await decline()).ok).toBe(true)
    await button('Ring again').waitFor()
    await shot('declined')
    await press('Leave call')
    await button('Start Voice Call').waitFor()

    // Robin calls.
    const calls = await answers(), card = p.locator('.incoming-call')
    await card.getByText('Robin').waitFor()
    await shot('incoming')
    await press('Answer')
    await waitFor(() => people().length === 2)
    // Their hub goes: out of the room soon, and it says why nobody is there.
    Object.assign(CALLS, { again: 300, gone: 1_500 })
    calls.leaves(); await answers()
    await waitFor(() => people().length === 2)
    gone = true
    await robin.off()
    await p.getByText('Robin can’t be reached right now.').first().waitFor({ timeout: 25_000 })
    expect(await button('Ring again').count()).toBe(0)
    await shot('gone')
    await press('Leave call')
    const off = p.locator('.call-button[aria-disabled]')
    await off.waitFor()
    await (phone ? off.tap({ force: true }) : off.click({ force: true }))
    await p.getByRole('alert').getByText('Robin can’t be reached right now.').waitFor()
    await shot('away')
    expect(await p.locator('.dm-call .voice-tile').count()).toBe(0)
  } finally { Object.assign(CALLS, was); await p.context().close(); if (gone) await robin.again() }
  await waitFor(() => f.hub.friends.calls.state(f.hub.friends.all()[0]!) === 'yes', { timeout: 40_000 })
}, 150_000)

test.skipIf(!ready)('a friend whose Vocorum knows no calls, and one this hub says nothing of', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  let call: string | undefined = 'old'
  await p.route((url) => url.pathname === '/client/friends', async (r) => {
    const response = await r.fetch(), json = await response.json()
    await r.fulfill({ response, json: { friends: json.friends.map(({ call: _, ...x }: { call?: string }) => ({ ...x, ...(call && { call }) })) } })
  })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.locator('.call-button[aria-disabled]').click({ force: true })
    await p.getByText('Robin’s Vocorum can’t take calls yet.').first().waitFor()
    call = undefined
    await p.reload()
    await p.getByText('Do you have a minute?').first().waitFor()
    await atRest(p)
    expect(await p.locator('.call-button').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

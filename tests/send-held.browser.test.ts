// What could not reach the hub goes again by itself, or waits on this device until he sends it, as he chooses.
import path from 'node:path'
import { build } from 'esbuild'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea')
const write = async (p: Page, text: string) => {
  await box(p).fill(text)
  if (await p.evaluate(() => matchMedia('(pointer: coarse)').matches)) await p.locator('.composer .send').first().click()
  else await box(p).press('Enter')
}
const row = (p: Page, text: string) => p.locator('.messages .message').filter({ hasText: text })
const onHub = (p: Page, channel: string, mark: string) => p.evaluate(async ([channel, mark]) =>
  ((await (await fetch(`/client/channels/${channel}/messages?limit=50`)).json()) as { messages: Array<{ content: string }> }).messages
    .map(m => m.content).filter(c => c.startsWith(mark!)), [channel!, mark!])
const back = (p: Page) => p.evaluate(() => { window.dispatchEvent(new Event('online')) })
const shots = process.env['FOLD_OUT']
const shot = async (p: Page, name: string) => { if (shots) { await p.waitForTimeout(400); await p.screenshot({ path: path.join(shots, `held-${name}.png`) }) } }
const HELD = 20_000 // tried for about 14 s first

const advanced = async (p: Page) => {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User Settings' }).click()
  await p.getByRole('button', { name: 'Advanced', exact: true }).first().click()
}

/** A page whose sends do not reach the hub while `away` is on. */
async function open(mode: 'phone' | 'desktop', hold: boolean) {
  const p = await f.page(mode, hold ? { 'send:hold': '1' } : {})
  const hub = { away: true, tries: 0 }
  await p.route('**/client/channels/*/messages', r => {
    if (r.request().method() !== 'POST') return r.fallback()
    hub.tries++
    return hub.away ? r.abort() : r.fallback()
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await box(p).waitFor()
  return { p, hub }
}

test.skipIf(!behaviour)('held: nothing goes until he sends it, in every chat, also after a reload', async () => {
  const { p, hub } = await open('desktop', true)
  const site = f.demo.website.id, thread = f.demo.thread.id
  try {
    await write(p, 'zz-held 1')
    await write(p, 'zz-held 2')
    await row(p, 'zz-held 1').getByText('Waiting to send').waitFor({ timeout: HELD })
    await row(p, 'zz-held 2').getByText('Waiting to send').waitFor()
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-held 3')
    await row(p, 'zz-held 3').getByText('Waiting to send').waitFor()
    hub.away = false
    const tries = hub.tries
    await back(p)
    await p.locator('.snackbar').getByText('Connected. 3 messages are waiting to send.').waitFor()
    await p.waitForTimeout(2_000)
    await p.reload()
    await row(p, 'zz-held 3').getByText('Waiting to send').waitFor()
    await p.waitForTimeout(2_000)
    expect(hub.tries, 'none went by itself').toBe(tries)
    // One goes alone, and what he writes now is not held back by those that wait.
    await row(p, 'zz-held 3').getByRole('button', { name: 'Retry' }).click()
    await write(p, 'zz-held 4')
    await expect.poll(() => onHub(p, thread, 'zz-held')).toEqual(['zz-held 3', 'zz-held 4'])
    expect(await onHub(p, site, 'zz-held')).toEqual([])
    await f.go(p, `#/c/${site}`)
    await row(p, 'zz-held 1').getByRole('button', { name: 'Send all' }).click()
    await expect.poll(() => onHub(p, site, 'zz-held')).toEqual(['zz-held 1', 'zz-held 2'])
    await expect.poll(() => p.getByText('Waiting to send').count()).toBe(0)
    expect(await row(p, 'zz-held').count()).toBe(2)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('held: what met no hub before the app was closed waits too, and what is written after it goes', async () => {
  const { p, hub } = await open('phone', true)
  const site = f.demo.website.id
  try {
    await write(p, 'zz-shut 1')
    await write(p, 'zz-shut 2')
    await expect.poll(() => hub.tries).toBeGreaterThan(0)
    await p.waitForTimeout(300)
    expect(await p.getByText('Waiting to send').count()).toBe(0)
    hub.away = false
    const tries = hub.tries
    await p.reload()
    await row(p, 'zz-shut 1').getByText('Waiting to send').waitFor()
    await row(p, 'zz-shut 2').getByText('Waiting to send').waitFor()
    await p.waitForTimeout(2_000)
    expect(hub.tries, 'none went by itself').toBe(tries)
    await write(p, 'zz-shut 3')
    await expect.poll(() => onHub(p, site, 'zz-shut')).toEqual(['zz-shut 3'])
    await p.locator('.snackbar').getByText('Connected. 2 messages are waiting to send.').waitFor()
    await p.locator('.snackbar').getByRole('button', { name: 'Send all' }).click()
    await expect.poll(() => onHub(p, site, 'zz-shut')).toEqual(['zz-shut 3', 'zz-shut 1', 'zz-shut 2'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('held: a moment without the hub is not an outage', async () => {
  const { p, hub } = await open('phone', true)
  try {
    await write(p, 'zz-blip')
    await expect.poll(() => hub.tries).toBeGreaterThan(1)
    hub.away = false
    await expect.poll(() => onHub(p, f.demo.website.id, 'zz-blip'), { timeout: 12_000 }).toEqual(['zz-blip'])
    expect(await p.getByText('Waiting to send').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the choice is in Settings: Send all beside it, and turning it back on sends what waits', async () => {
  const { p, hub } = await open('desktop', false)
  const site = f.demo.website.id
  try {
    await advanced(p)
    const choice = p.getByRole('switch', { name: 'Send when the hub is back' })
    await choice.waitFor()
    expect(await choice.getAttribute('aria-checked')).toBe('true')
    await choice.click()
    await shot(p, 'settings')
    await p.keyboard.press('Escape')
    await write(p, 'zz-choice 1')
    await write(p, 'zz-choice 2')
    await row(p, 'zz-choice 2').getByText('Waiting to send').waitFor({ timeout: HELD })
    hub.away = false
    await shot(p, 'rows')
    await advanced(p)
    await p.locator('.settings-layer').getByText('2 messages are waiting to send').waitFor()
    expect(await p.locator('.settings-layer').getByRole('button', { name: 'Send all' }).isVisible()).toBe(true)
    await shot(p, 'settings-waiting')
    expect(await onHub(p, site, 'zz-choice')).toEqual([])
    await choice.click()
    await expect.poll(() => onHub(p, site, 'zz-choice')).toEqual(['zz-choice 1', 'zz-choice 2'])
    await expect.poll(() => p.locator('.settings-layer').getByText('waiting to send').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || !shots)('stills of what waits on a phone', async () => {
  for (const theme of ['vocorum', 'dark']) {
    const { p } = await open('phone', true)
    await p.evaluate(theme => { localStorage.setItem('theme', theme); document.documentElement.dataset['theme'] = theme }, theme)
    await write(p, 'Run the tests again before the release')
    await write(p, 'And tell me what failed')
    await row(p, 'And tell me').getByText('Waiting to send').waitFor({ timeout: HELD })
    await shot(p, `phone-${theme}`)
    await row(p, 'And tell me').getByText('And tell me').click()
    await p.getByRole('menuitem', { name: 'Send all' }).or(p.getByRole('button', { name: 'Send all' })).last().waitFor()
    await shot(p, `phone-sheet-${theme}`)
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('as before unless he chose: what waits goes by itself', async () => {
  const { p, hub } = await open('phone', false)
  try {
    await write(p, 'zz-self')
    await expect.poll(() => hub.tries, { timeout: HELD }).toBeGreaterThan(3)
    expect(await p.getByText('Waiting to send').count()).toBe(0)
    hub.away = false
    await back(p)
    await expect.poll(() => onHub(p, f.demo.website.id, 'zz-self')).toEqual(['zz-self'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('voice notes wait with the rest and go with Send all', async () => {
  const p = await f.page('desktop')
  const origin = 'http://127.0.0.1:8713'
  const { outputFiles } = await build({ bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { store } from './store.ts'
      import { api, ApiError } from './api.ts'
      import { bindInput, inputHub } from './input-owner.ts'
      import { voiceKey } from './voiceDraft.ts'
      import { deliverVoice } from './voice-outbox.ts'
      import { heldCount, sendHeld, setHoldsUnsent } from './unsent.ts'
      const me = { id: '31', username: 'Reader' }, channel = '71'
      const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [{ id: channel, type: 0 }], threads: [], features: ['message-nonce'] }
      bindInput(state); store.data.state = state
      store.data.messages = { [channel]: { list: [], loading: false, hasMore: false } }
      const box = voiceKey(inputHub(state), me.id, channel), posts = []
      let away = true, tries = 0
      api.upload = async () => ({ id: '1000000000000000001' })
      api.send = async (id, body) => {
        tries++
        if (away) throw new ApiError(0, 'Away')
        posts.push(body.nonce)
        return { id: '9' + posts.length, author: me, channel_id: channel, nonce: body.nonce, content: '', flags: 8192, attachments: [{ id: body.attachmentIds[0] }], embeds: [], mentions: [] }
      }
      setHoldsUnsent(true)
      window.scene = {
        send: nonce => deliverVoice({ key: box, nonce, name: 'voice-message.m4a', blob: new Blob([new Uint8Array(4000)], { type: 'audio/mp4' }), meta: { durationSecs: 3, waveform: '' } }),
        back() { away = false; window.dispatchEvent(new Event('online')) },
        all: sendHeld,
        read: () => ({ held: heldCount(), posts, tries, rows: store.data.messages[channel].list.filter(m => m.local).map(m => [m.nonce, Boolean(m.local_waiting)]) }),
      }` } })
  await p.context().route(`${origin}/**`, r => r.fulfill({ contentType: 'text/html', body: `<body><script>${outputFiles[0]!.text.replaceAll('</script', '<\\/script')}</script>` }))
  try {
    await p.goto(`${origin}/`)
    const read = () => p.evaluate(() => (window as any).scene.read())
    await p.evaluate(async () => { const s = (window as any).scene; await s.send('505'); await s.send('506') })
    await expect.poll(async () => (await read()).held, { timeout: HELD }).toBe(2)
    const { tries } = await read()
    await p.evaluate(() => (window as any).scene.back())
    await p.waitForTimeout(1_500)
    expect(await read()).toMatchObject({ held: 2, tries, posts: [], rows: [['505', true], ['506', true]] })
    await p.evaluate(() => (window as any).scene.all())
    await expect.poll(async () => (await read()).posts).toEqual(['505', '506'])
    expect((await read()).held).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

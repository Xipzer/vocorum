// A line that is up and brings nothing: no error, no answer (a hotel's net, a train in a tunnel). What he sends then
// stands in the chat, also after a restart on that same line, and goes by itself once the line is good: once, in order.
import type { Page, Route, WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  await f.hub.telemetry.set(false)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** Everything this page asks of the hub, and its connection, over a line that can go silent. */
async function line(p: Page) {
  let silent = false
  const sockets = new Set<WebSocketRoute>(), asked: string[] = []
  await p.routeWebSocket('**/client/events', (client) => {
    sockets.add(client)
    if (silent) return
    const hub = client.connectToServer()
    client.onMessage((m) => { if (!silent) hub.send(m) })
    hub.onMessage((m) => { if (!silent) client.send(m) })
  })
  await p.route('**/client/**', (r: Route) => {
    if (!silent) return r.fallback()
    asked.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`)
  })
  return {
    asked,
    silent: () => { silent = true },
    good: async () => {
      silent = false
      for (const s of sockets) await s.close().catch(() => {})
      sockets.clear()
    },
  }
}
// The device keeps what the next start opens on as the page is put away, not more than once a minute.
const putAway = (p: Page) => p.evaluate(() => {
  const now = performance.now.bind(performance)
  performance.now = () => now() + 120_000
  window.dispatchEvent(new Event('pagehide'))
  performance.now = now
})
const rows = (p: Page) => p.locator('.messages .message').evaluateAll((all) => all.map((m) => m.querySelector('.voice-note, .voice-message, [class*=voice]') ? 'note' : m.querySelector('.markdown')?.textContent?.trim() ?? ''))
const atHub = async (channel: string) => (await f.hub.twin.prisma.message.findMany({ where: { channelId: channel }, orderBy: { id: 'asc' } })).map((m) => m.content || 'note')

for (const spoken of [false, true]) test.skipIf(!behaviour || (spoken && engine === 'webkit'))(`what he sent on a silent line stands there after a restart, and goes once the line is good${spoken ? ', with a voice note' : ''}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Never opened ${spoken ? 'there' : 'here'}` })
  const p = await f.page('desktop'), box = p.locator('.composer textarea')
  const write = async (words: string) => { await box.fill(words); await box.press('Enter') }
  try {
    const hub = await line(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.messages .message').first().waitFor()
    await p.waitForTimeout(1_000)
    await putAway(p)
    await p.waitForTimeout(1_000)
    hub.silent()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, thread.id)
    await p.getByPlaceholder(`Message "${thread.name}"`).waitFor()
    await write('first words')
    await p.locator('.composer input[type=file]').setInputFiles({ name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from('words') })
    await write('with a file')
    const all = ['first words', 'with a file']
    if (spoken) {
      await p.getByRole('button', { name: 'Record a voice message' }).click()
      await p.locator('.recording-label').waitFor()
      await p.waitForTimeout(1_500)
      await p.getByRole('button', { name: 'Send voice message' }).click()
      all.push('note')
    }
    await write('last words')
    all.push('last words')
    await expect.poll(() => rows(p), { timeout: 10_000 }).toEqual(all)
    await p.waitForTimeout(1_000)

    await p.reload()
    await expect.poll(() => rows(p), { timeout: 10_000 }).toEqual(all)
    await expect.poll(() => hub.asked.filter((a) => a === 'POST /client/uploads').length, { timeout: 10_000 }).toBeGreaterThan(1)
    expect(await atHub(thread.id)).toEqual([])

    await p.waitForTimeout(4_000)
    await hub.good()
    await expect.poll(() => atHub(thread.id), { timeout: 20_000 }).toEqual(all)
    await expect.poll(() => rows(p), { timeout: 10_000 }).toEqual(all)
    expect(await p.locator('.messages .message.sending').count()).toBe(0)
    await p.waitForTimeout(3_000)
    expect(await atHub(thread.id)).toEqual(all)
  } finally { await p.context().close() }
}, 120_000)

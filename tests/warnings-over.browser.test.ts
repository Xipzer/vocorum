// A warning goes as its cause does, also when that ended somewhere else: a message that was lost and sent again, what a
// computer said before it went off, a list that was not read, an alert whose message was read on another device.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TextChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT, pairedDevice, waitFor, type TestDevice } from './helpers.ts'

let f: Fold, phone: TestDevice, site: TextChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  phone = await pairedDevice(f.hub, 'elsewhere')
  site = f.demo.website
}, 90_000)
afterAll(async () => { await f?.stop() })
const check = (name: string, run: () => Promise<void>) => test.skipIf(!behaviour)(name, run, 90_000)
const me = () => f.hub.options.config.ownerUserId
const tell = async (path: string, method: string, body: unknown, credential = f.demo.credential) => {
  const answer = await fetch(`${f.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`)
}
const say = (chat: string, content: string) => phone.json(`/client/channels/${chat}/messages`, { method: 'POST', json: { content } }) as Promise<{ id: string }>

check('a message its computer did not get offers Send again, and says no more once those words are there again', async () => {
  const thread = await site.threads.create({ name: 'Lost on the way' })
  await thread.send('Ready')
  await tell('/hub/hello', 'POST', { features: ['live', 'delivery-v1'] })
  const p = await f.page('desktop', { theme: 'dark' })
  await f.go(p, `#/c/${thread.id}`)
  const { id } = await say(thread.id, 'Paint the pier')
  const { obligations } = f.hub.twin
  const owed = await waitFor(async () => (await obligations.owedBy('demo-laptop', 10)).find((o) => o.messageId === id) ?? (await obligations.owedBy(f.hub.sessions.summaryOf(thread.id)?.machine?.toLowerCase() ?? '', 10)).find((o) => o.messageId === id))
  await obligations.settle(owed.id, owed.revision, 'failed', 'its folder is gone', null)
  f.hub.inbox.given((await obligations.byId(owed.id))!)
  const row = p.locator(`#m-${id}`)
  await expect.poll(() => row.getByRole('alert').innerText().catch(() => '')).toMatch(/Not received by .*its folder is gone\s+Send again\s*$/)
  await row.getByRole('button', { name: 'Send again' }).click()
  await expect.poll(() => p.locator('.composer textarea, .composer [contenteditable]').first().evaluate((el) => (el as HTMLTextAreaElement).value ?? el.textContent)).toContain('Paint the pier')
  // Sent on the other device.
  await say(thread.id, 'Paint the pier')
  await row.getByText('Sent again', { exact: true }).waitFor()
  expect(await row.getByRole('alert').count()).toBe(0)
  await p.context().close()
})

check('one lost with the queue is made good by sending it again', async () => {
  const thread = await site.threads.create({ name: 'Lost with the queue' })
  await thread.send('Ready')
  const lost = await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: me(), content: 'Count the lamps', extra: { delivery: 'queue', delivery_outcome: 'dropped' } })
  const p = await f.page('desktop', { theme: 'dark' })
  await f.go(p, `#/c/${thread.id}`)
  const tag = p.locator(`#m-${lost.id} .queue-tag`)
  await expect.poll(() => tag.innerText().catch(() => '')).toContain('Not run: the queue was lost in a restart')
  await say(thread.id, 'Count the lamps')
  await expect.poll(() => tag.innerText()).toBe('Sent again')
  await p.context().close()
})

check('a routine that a computer called broken before it went off is no alarm', async () => {
  const { clientId, secret } = await f.hub.store.addBot('quiet-box')
  await f.hub.reload()
  const routine = { id: '7', prompt: 'Look at the tide', schedule: '0 9 * * *', channel_id: site.id, status: 'failed' }
  await tell('/hub/mirror/routines', 'PUT', { routines: [routine] }, `${clientId}:${secret}`)
  await tell('/hub/mirror/routines', 'PUT', { routines: [{ ...routine, prompt: 'Look at the lamps' }] })
  const p = await f.page('desktop', { theme: 'dark' })
  await p.addInitScript(() => sessionStorage.setItem('scheduledPanel', 'on'))
  await f.go(p, NO_CHAT)
  const row = (words: string) => p.locator('.reminder-row.routine').filter({ hasText: words })
  await row('Look at the lamps').waitFor()
  expect(await row('Look at the lamps').getAttribute('data-edge')).toBe('failed')
  expect(await row('Look at the tide').getAttribute('data-edge')).toBeNull()
  await p.getByText('(offline)').waitFor()
  await p.context().close()
})

check('a list that could not be read at the start is read again', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  let asked = 0
  await p.route('**/client/routines', (r) => (++asked === 1 ? r.fulfill({ status: 502, body: '' }) : r.fallback()))
  await f.go(p, NO_CHAT)
  await expect.poll(() => asked, { timeout: 10_000 }).toBeGreaterThan(1)
  await p.waitForTimeout(3000)
  const until = asked
  await p.waitForTimeout(5000)
  expect(asked).toBe(until)
  await p.context().close()
})

check('a page to confirm that was opened elsewhere while the line was cut is not asked for any more', async () => {
  const p = await f.page('phone', { theme: 'dark' })
  let cut = () => {}
  await p.routeWebSocket('**/client/events*', (ws) => {
    ws.connectToServer()
    cut = () => void ws.close({ code: 1001 })
  })
  await f.go(p, NO_CHAT)
  await phone.json('/client/confirm/elsewhere', { method: 'POST', json: { url: '#/settings/secrets' } })
  const offer = p.locator('.open-here')
  await offer.waitFor()
  cut()
  await offer.waitFor({ state: 'detached', timeout: 15_000 })
  await p.context().close()
})

check('an alert in a browser goes as its message is read on another device', async () => {
  const thread = await site.threads.create({ name: 'Read elsewhere' })
  const said = await thread.send('The tide is high'), later = await thread.send('And falling')
  const p = await f.page('desktop', { theme: 'dark' })
  // The kit's windows have no worker: what it would show stands in for it.
  await p.addInitScript((alerts) => {
    const shown = ((window as any).shown = alerts.map((data) => ({ title: data.title, tag: data.title, data, close: () => void shown.splice(shown.findIndex((a: { data: unknown }) => a.data === data), 1) })))
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => {}, getRegistration: async () => ({ getNotifications: async () => [...shown] }), addEventListener() {}, removeEventListener() {} } })
  }, [{ title: 'read', channel_id: thread.id, message_id: said.id, kind: 'message' }, { title: 'new', channel_id: thread.id, message_id: later.id, kind: 'message' }])
  await f.go(p, NO_CHAT)
  const shown = () => p.evaluate(() => (window as any).shown.map((n: { title: string }) => n.title).sort())
  await p.waitForTimeout(1500)
  expect(await shown()).toEqual(['new', 'read'])
  await phone.fetch('/client/read', { method: 'PUT', json: { read: { [thread.id]: said.id } } })
  await expect.poll(shown, { timeout: 10_000 }).toEqual(['new'])
  // Asleep, he was asked something: back again, the page still knows only what was so before, and its line can look open.
  await p.evaluate(([id, at]) => {
    (window as any).shown.push({ title: 'asked', tag: id, data: { channel_id: id, message_id: `${BigInt(at!) + 1n}`, kind: 'needs_you' }, close: () => { (window as any).shown = [] } })
    document.dispatchEvent(new Event('visibilitychange'))
  }, [thread.id, later.id])
  await p.waitForTimeout(2500)
  expect(await shown()).toContain('asked')
  await p.context().close()
})

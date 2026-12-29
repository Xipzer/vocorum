// What a screen reader is told without asking, in the order it is told: what an agent does next, once each and never a step of it;
// where he has gone; that the line is lost, once, and back only after that. And what it is told of a message he steps onto.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold, epoch = '', seq = Date.now()
const runs = new Map<string, { startedAt: number; waiting: boolean }>()
const tell = async (path: string, method: string, body: unknown) => {
  const res = await fetch(`${f.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`)
  return res.json() as Promise<Record<string, unknown>>
}
const activity = (ended: object[] = []) => tell('/hub/activity', 'PUT', { epoch, seq: ++seq, ended, threads: [...runs].map(([id, r]) => ({ id, running: true, workers: false, waiting: r.waiting, startedAt: r.startedAt })) })
const begin = (...all: ThreadChannel[]) => { for (const { id } of all) runs.set(id, { startedAt: Date.now(), waiting: false }); return activity() }
const end = (how: 'finished' | 'failed', ...all: ThreadChannel[]) => { for (const { id } of all) runs.delete(id); return activity(all.map(({ id }) => ({ id, how, at: Date.now() }))) }
const thread = async (name: string) => { const t = await f.demo.kimaki.threads.create({ name }) as ThreadChannel; await t.send('Ready.'); return t }
const choice = (label: string, id: string) => ({ type: 2, style: 2, label, custom_id: id })
const asks = async (t: ThreadChannel, words: string) => {
  await t.send({ content: words, components: [{ type: 1, components: [choice('The old one', 'old'), choice('The new one', 'new')] }] as never })
  runs.get(t.id)!.waiting = true
  await activity()
}

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  epoch = String((await waitFor(() => tell('/hub/hello', 'POST', { features: ['live', 'activity-v1', 'thread-background', 'delivery'] }).catch(() => null), { timeout: 30_000 }))!['activityEpoch'])
  await activity()
}, 90_000)
afterAll(async () => { await f?.stop() })

// Its voice stands in a closed tree, which only its maker can look into.
const opened = async (...how: Parameters<Fold['page']>) => {
  const p = await f.page(...how)
  await p.addInitScript(() => {
    const { attachShadow } = Element.prototype
    Element.prototype.attachShadow = function (init) {
      const root = attachShadow.call(this, init)
      if (this.classList.contains('aloud')) queueMicrotask(() => Object.assign(window, { voice: root.firstElementChild }))
      return root
    }
  })
  return p
}
/** Every sentence that comes into the voice, from here on. */
async function listens(p: Page) {
  await p.evaluate(() => {
    const said = (window as unknown as { said: string[] }).said = []
    new MutationObserver((all) => { for (const { addedNodes } of all) for (const n of addedNodes) (said as string[]).push(n.textContent ?? '') }).observe((window as unknown as { voice: Element }).voice, { childList: true })
  })
  return { all: () => p.evaluate(() => (window as unknown as { said: string[] }).said), clear: () => p.evaluate(() => { (window as unknown as { said: string[] }).said.length = 0 }) }
}
const write = async (p: Page, words: string, phone: boolean) => {
  const box = p.locator('.composer textarea').first()
  await box.fill(words)
  if (phone) await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).first().tap()
  else await box.press('Enter')
}

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`an agent works, asks, is answered, is done and fails: once each, no step, not his own words, ${size}`, async () => {
    const a = await thread(`Harbour lamps ${size}`), p = await opened(size, {}, { touch: size === 'phone' })
    try {
      await p.route('**/client/interactions', (r) => r.fulfill({ json: { acknowledged: true, type: 6, interactionId: '702' } }))
      await f.go(p, `#/c/${a.id}`)
      await p.locator('.composer textarea').first().waitFor()
      const { all } = await listens(p)
      await write(p, 'Light the lamps, please', size === 'phone')
      await begin(a)
      await a.send('-# ┣ read src/lamp.ts')
      const m = await a.send('I look')
      for (const more of ['I look at', 'I look at the lamps', 'I look at the lamps by the water.']) await m.edit(more)
      await expect.poll(all).toEqual(['Working'])
      await asks(a, '**Question:** Which lamp first?')
      await expect.poll(all).toEqual(['Working', 'Asks: Which lamp first?'])
      await p.locator('.message').getByRole('button', { name: 'The old one' }).last().click()
      await expect.poll(all).toEqual(['Working', 'Asks: Which lamp first?', 'Chosen: The old one'])
      await a.send('The old one, then.')
      await begin(a)
      await expect.poll(all).toEqual(['Working', 'Asks: Which lamp first?', 'Chosen: The old one', 'Working'])
      await a.send('All lamps burn.')
      await end('finished', a)
      await expect.poll(all).toEqual(['Working', 'Asks: Which lamp first?', 'Chosen: The old one', 'Working', 'Done'])
      await begin(a)
      await expect.poll(async () => (await all()).length).toBe(6)
      await end('failed', a)
      await expect.poll(async () => (await all()).slice(5)).toEqual(['Working', 'Failed'])
    } finally { runs.clear(); await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)('elsewhere: what asks comes first and by name, several are one sentence, a note over the page is not said again as a question', async () => {
  const [here, asked, one, two, noted] = [await thread('Pier'), await thread('Rope store'), await thread('Net loft'), await thread('Boat shed'), await thread('Tide table')]
  const p = await opened('desktop')
  try {
    await f.go(p, `#/c/${here.id}`)
    await begin(asked, one, two, noted)
    await p.locator(`[data-nav="${noted.id}"]`).first().waitFor()
    await p.waitForTimeout(1500)
    const { all, clear } = await listens(p)
    await Promise.all([end('failed', one, two), asks(asked, 'Which rope is it?')])
    await expect.poll(all).toEqual(['Rope store asks: Which rope is it? 2 agents failed'])
    await clear()
    await noted.send(`<@${f.owner}> high water is at six. Shall I go on?`)
    await expect.poll(all).toEqual([expect.stringMatching(/in Tide table: .*Shall I go on\?$/)])
    await p.waitForTimeout(1500)
    expect(await all()).toHaveLength(1)
  } finally { runs.clear(); await activity(); await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a chat that opens says its name before anything in it, with its question', async () => {
  const [from, to] = [await thread('Slipway'), await thread('Light house')], p = await opened('desktop')
  try {
    await begin(to)
    await asks(to, 'Which light is it?')
    await f.go(p, `#/c/${from.id}`)
    const row = p.locator(`.sidebar [data-nav="${to.id}"]`).first()
    await row.waitFor()
    const { all } = await listens(p)
    await row.click()
    await expect.poll(all).toEqual(['Light house. Asks: Which light is it?'])
    await p.waitForTimeout(1500)
    expect(await all()).toEqual(['Light house. Asks: Which light is it?'])
  } finally { runs.clear(); await activity(); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a lost line is said once, and that it is back only after that', async () => {
  const at = await thread('Breakwater'), p = await opened('desktop')
  let away = false
  const open = new Set<{ close(o?: object): Promise<void> }>()
  await p.routeWebSocket('**/client/events', (c) => { if (away) return void c.close({ code: 1001 }); c.connectToServer(); open.add(c) })
  await p.route('**/client/**', (r) => (away ? r.abort() : r.fallback()).catch(() => {}))
  try {
    await f.go(p, `#/c/${at.id}`)
    await p.locator('.composer textarea').first().waitFor()
    const { all } = await listens(p)
    away = true
    for (const c of open) await c.close({ code: 1001 }).catch(() => {})
    await expect.poll(all, { timeout: 20_000 }).toEqual(['Couldn’t connect to the hub'])
    await p.waitForTimeout(4000)
    away = false
    await p.evaluate(() => void window.dispatchEvent(new Event('online')))
    await expect.poll(all, { timeout: 20_000 }).toEqual(['Couldn’t connect to the hub', 'Connected'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a message he steps onto is told by its writer, its words and its time, also where the page leaves its writer out', async () => {
  const at = await thread('Chandlery'), p = await opened('desktop')
  try {
    await at.send('The **first** of two')
    await at.send('The second?')
    await f.go(p, `#/c/${at.id}`)
    await p.getByRole('article', { name: /^Workstation: The first of two\. \d/ }).waitFor()
    await p.getByRole('article', { name: /^Workstation: The second\? \d/ }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

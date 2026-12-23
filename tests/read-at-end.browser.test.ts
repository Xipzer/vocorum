// A chat he has read to the end is read (Xipz, 21 Dec 2026, on Windows): the hub had restarted, he went
// through his threads to the end of each, and they stayed white with their white dot. While the newest
// page was still to come, reaching the end read nothing, and nothing asked again once it had come.
// The end reads what is known to be whole: up to the newest message loaded when the hub went away, never
// past one that may be missing, and the rest by itself when the newest page is in.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message, TextChannel, ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { pairedDevice, type TestDevice } from './helpers.ts'
import { behaviour, startFold, type AppMode, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
let reader: TestDevice
let made = 0

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  reader = await pairedDevice(f.hub, 'reader')
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

type Mode = { name: string; size: 'desktop' | 'phone'; options: AppMode & { touch?: boolean } }
const COMPUTER: Mode = { name: 'a computer', size: 'desktop', options: {} }
const PHONE: Mode = { name: 'a phone as the app', size: 'phone', options: { touch: true, ios: true } }
const MODES = [COMPUTER, PHONE]

// A thread of its own for each window, more than a screen long. (The list never marks an open channel
// unread, only a thread.)
async function long(where?: TextChannel) {
  const channel: TextChannel | ThreadChannel = where ?? await f.demo.website.threads.create({ name: `Read at end ${made++}` })
  const sent: Message[] = []
  for (let i = 0; i < 24; i++) sent.push(await channel.send(`Line ${i}\nmore of it\nand more`))
  return { channel, sent, last: sent.at(-1)! }
}
type Chat = { id: string; send: (text: string) => Promise<Message> }
// He is further up in the open chat when two more come: loaded, below him, unread.
async function behind(p: Page, to: Chat, newest: Message, chat = '.app > .chat') {
  await shown(p, newest, chat)
  await isRow(p, to.id, 'read')
  await further(p, chat)
  await to.send('Below him, one')
  const last = await to.send('Below him, two')
  await p.locator(`${chat} #m-${last.id}`).waitFor({ state: 'attached' })
  await isRow(p, to.id, 'unread')
  return last
}

const onHub = async (id: string) => (await reader.json('/client/state')).read?.[id] as string | undefined
const goto = (p: Page, hash: string) => p.evaluate((h) => { location.hash = h }, hash)
const shown = (p: Page, m: Message, chat = '.app > .chat') => p.locator(`${chat} #m-${m.id}`).waitFor()
const isRow = (p: Page, id: string, want: 'unread' | 'read') =>
  expect.poll(() => p.locator(`.sidebar [data-nav="${id}"]`).getAttribute('class').then((c) => /\bunread\b/.test(c ?? '') ? 'unread' : 'read'), { timeout: 8000 }).toBe(want)
// By hand, as he does: the wheel over the messages; on the phone the same scroll and its event.
async function toEnd(p: Page, mode: Mode, chat = '.app > .chat') {
  const box = p.locator(`${chat} .chat-history`)
  const end = () => box.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2)
  if (mode.size === 'desktop') {
    await box.hover()
    for (let i = 0; i < 40 && !(await end()); i++) { await p.mouse.wheel(0, 600); await p.waitForTimeout(40) }
    // WebKit tells the page of the wheel's last pixels a frame after the offset has them.
    await box.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))))
  } else await box.evaluate((el) => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true }))
    el.scrollTop = el.scrollHeight
  })
  await expect.poll(end).toBe(true)
}
async function open(mode: Mode, hash: string) {
  const p = await f.page(mode.size, {}, mode.options)
  const gap = await hubGap(f, p, mode.options.ios, { refuse: true })
  await f.go(p, hash)
  return { p, ...gap }
}
const pages = /\/client\/channels\/\d+\/messages(\?|$)/

for (const mode of MODES) {
  test.skipIf(!behaviour)(`${mode.name}: read to the end while the hub is away, then left: read, and the hub hears of it`, async () => {
    const { channel, last: first } = await long()
    const { p, away, back } = await open(mode, `#/c/${channel.id}`)
    try {
      const last = await behind(p, channel, first)
      await away()
      await toEnd(p, mode)
      await isRow(p, channel.id, 'read')
      await goto(p, `#/c/${f.demo.website.id}`)
      await back()
      await expect.poll(() => onHub(channel.id)).toBe(last.id)
      await isRow(p, channel.id, 'read')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${mode.name}: a message that came while the hub was away is not read before it is shown`, async () => {
    const { channel, last: first } = await long()
    const { p, away, back } = await open(mode, `#/c/${channel.id}`)
    try {
      const last = await behind(p, channel, first)
      await away()
      const missed = await channel.send('Came while the hub was away')
      await toEnd(p, mode)
      // Its page is held: until it is in, only what was loaded is read.
      let release = () => {}
      const held = new Promise<void>((r) => (release = r))
      await p.route(pages, async (r) => { await held; await r.fallback() })
      await back()
      await expect.poll(() => onHub(channel.id)).toBe(last.id)
      const live = await channel.send('Came after')
      await p.waitForTimeout(500)
      expect(await onHub(channel.id)).toBe(last.id)
      await isRow(p, channel.id, 'unread')
      release()
      // Still at the end when it comes: the rest is read by itself.
      await shown(p, missed)
      await shown(p, live)
      await expect.poll(() => onHub(channel.id)).toBe(live.id)
      await isRow(p, channel.id, 'read')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${mode.name}: a message that comes between the request of the newest page and its answer is unread until it is drawn`, async () => {
    const { channel, last: first } = await long()
    const { p, away, back } = await open(mode, `#/c/${channel.id}`)
    try {
      const last = await behind(p, channel, first)
      await away()
      await toEnd(p, mode)
      let release = () => {}, answered = 0
      const held = new Promise<void>((r) => (release = r))
      await p.route(pages, async (r) => { const response = await r.fetch(); answered++; await held; await r.fulfill({ response }) })
      await back()
      await expect.poll(() => answered).toBeGreaterThan(0)
      const between = await channel.send('Not in that answer')
      await expect.poll(() => onHub(channel.id)).toBe(last.id)
      await p.waitForTimeout(500)
      expect(await onHub(channel.id)).toBe(last.id)
      expect(await p.locator(`#m-${between.id}`).count()).toBe(0)
      await isRow(p, channel.id, 'unread')
      release()
      await shown(p, between)
      await expect.poll(() => onHub(channel.id)).toBe(between.id)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${mode.name}: further up when the hub is back: nothing is read`, async () => {
    const { channel, last: first } = await long()
    const { p, away, back } = await open(mode, `#/c/${channel.id}`)
    try {
      await behind(p, channel, first)
      // What he saw on opening it: reads are sent a moment after.
      await expect.poll(() => onHub(channel.id)).toBe(first.id)
      await away()
      await channel.send('Came while the hub was away')
      await back()
      await p.waitForTimeout(2500)
      expect(await onHub(channel.id)).toBe(first.id)
      await isRow(p, channel.id, 'unread')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${mode.name}: left before that message came: the chat is unread from it`, async () => {
    const { channel, last: first } = await long()
    const { p, away, back } = await open(mode, `#/c/${channel.id}`)
    try {
      const last = await behind(p, channel, first)
      await away()
      await toEnd(p, mode)
      await channel.send('Came while the hub was away')
      await goto(p, `#/c/${f.demo.website.id}`)
      await back()
      await expect.poll(() => onHub(channel.id)).toBe(last.id)
      await isRow(p, channel.id, 'unread')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${mode.name}: a cold start with the kept page: read to its end before the newest page is in`, async () => {
    const { channel, last: first } = await long()
    const { p } = await open(mode, `#/c/${channel.id}`)
    try {
      const last = await behind(p, channel, first)
      await goto(p, `#/c/${f.demo.website.id}`)
      await p.waitForTimeout(1500)
      let release = () => {}
      const held = new Promise<void>((r) => (release = r))
      await p.route(pages, async (r) => { await held; await r.fallback() })
      await p.reload()
      await goto(p, `#/c/${channel.id}`)
      await shown(p, last)
      await toEnd(p, mode)
      await expect.poll(() => onHub(channel.id)).toBe(last.id)
      await isRow(p, channel.id, 'read')
      release()
    } finally { await p.context().close() }
  }, 60_000)
}

for (const kind of ['behind another window', 'hidden'] as const) test.skipIf(!behaviour)(`the window is ${kind} when the hub is back: read only when he looks`, async () => {
  const { channel, last: first } = await long()
  const { p, away, back } = await open(COMPUTER, `#/c/${channel.id}`)
  try {
    const last = await behind(p, channel, first)
    await p.evaluate((kind) => {
      const w = window as any
      w.__front = false
      if (kind === 'hidden') Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => w.__front ? 'visible' : 'hidden' })
      else document.hasFocus = () => w.__front
    }, kind)
    await away()
    await toEnd(p, COMPUTER)
    await back()
    await p.waitForTimeout(1500)
    expect(await onHub(channel.id)).not.toBe(last.id)
    await isRow(p, channel.id, 'unread')
    await p.evaluate((kind) => {
      ;(window as any).__front = true
      if (kind === 'hidden') document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    }, kind)
    await isRow(p, channel.id, 'read')
    await expect.poll(() => onHub(channel.id)).toBe(last.id)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('opened at a message, then read to the end while the hub is away', async () => {
  const { channel, sent, last: first } = await long()
  const { p, away, back } = await open(COMPUTER, `#/c/${channel.id}/${sent[8]!.id}`)
  try {
    await shown(p, sent[8]!)
    await p.waitForTimeout(800)
    await channel.send('Below him, one')
    const last = await channel.send('Below him, two')
    await p.locator(`#m-${last.id}`).waitFor({ state: 'attached' })
    await isRow(p, channel.id, 'unread')
    await away()
    await toEnd(p, COMPUTER)
    await isRow(p, channel.id, 'read')
    await back()
    await expect.poll(() => onHub(channel.id)).toBe(last.id)
  } finally { await p.context().close() }
}, 60_000)

const ownChannel = async () => (await f.demo.kimaki.guild.channels.create({ name: `read-at-end-${made++}`, parent: f.demo.kimaki.parentId })) as TextChannel
const further = async (p: Page, chat = '.app > .chat') => {
  await p.locator(`${chat} .chat-history`).evaluate((el) => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true }))
    el.scrollTop = 0
  })
  await p.waitForTimeout(300)
}

test.skipIf(!behaviour)('a thread beside its channel is read at its own end, and the channel at its own', async () => {
  const { channel, last: first } = await long(await ownChannel())
  const thread = await first.startThread({ name: `Beside ${made++}` })
  let newest!: Message
  for (let i = 0; i < 24; i++) newest = await thread.send(`Reply ${i}\nmore of it\nand more`)
  const { p, away, back } = await open(COMPUTER, `#/c/${channel.id}`)
  try {
    await shown(p, first)
    await p.locator('.app > .chat .thread-card').last().click()
    const last = await behind(p, thread, newest, '.split-panel')
    await expect.poll(() => onHub(channel.id)).toBe(first.id)
    await further(p)
    const below = await channel.send('Below him')
    await p.locator(`.app > .chat #m-${below.id}`).waitFor({ state: 'attached' })
    await away()
    await toEnd(p, COMPUTER, '.split-panel')
    await isRow(p, thread.id, 'read')
    await back()
    await expect.poll(() => onHub(thread.id)).toBe(last.id)
    expect(await onHub(channel.id)).toBe(first.id)
    await toEnd(p, COMPUTER)
    await expect.poll(() => onHub(channel.id)).toBe(below.id)
  } finally { await p.context().close() }
}, 60_000)

// A little short of the end, with the newest message in view to its last line and only the room under it below the
// view: he has seen it. With that line out of view he has not.
for (const mode of MODES)
  test.skipIf(!behaviour)(`${mode.name}: the newest message in view to its last line is read, short of the very end; one cut off is not`, async () => {
    const { channel } = await long()
    const { p } = await open(mode, `#/c/${f.demo.website.id}`)
    const box = p.locator('.app > .chat .chat-history')
    const stop = (id: string, over: number) => box.evaluate((el, [id, over]) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true }))
      el.scrollTop += document.getElementById(`m-${id}`)!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom - over
      return el.scrollHeight - el.clientHeight - el.scrollTop
    }, [id, over] as const)
    try {
      await goto(p, `#/c/${channel.id}`)
      await toEnd(p, mode)
      await isRow(p, channel.id, 'read')
      const room = await box.evaluate((el) => { const last = [...el.querySelectorAll('[id^="m-"]')].at(-1)!; return el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom })
      expect(room).toBeGreaterThan(8)
      await stop(channel.lastMessageId!, 40)
      await p.waitForTimeout(400)
      const next = await channel.send('The next one\nin two lines')
      await p.locator(`#m-${next.id}`).waitFor({ state: 'attached' })
      await p.waitForTimeout(400)
      await isRow(p, channel.id, 'unread')
      await stop(next.id, 10)
      await p.waitForTimeout(400)
      await isRow(p, channel.id, 'unread')
      // Read, its New line goes, and the list is that much shorter.
      expect(await stop(next.id, -4)).toBeGreaterThan(3)
      await isRow(p, channel.id, 'read')
      await expect.poll(() => onHub(channel.id)).toBe(next.id)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('the newest message of a channel was deleted: the end of what is left reads it', async () => {
  const { channel, sent, last: first } = await long(await ownChannel())
  await reader.json('/client/read', { method: 'PUT', json: { read: { [channel.id]: sent[5]!.id } } })
  await first.delete()
  const { p } = await open(COMPUTER, `#/c/${channel.id}`)
  const leave = async () => { await goto(p, `#/c/${f.demo.website.id}`); await p.locator(`.app > .chat #m-${sent.at(-2)!.id}`).waitFor({ state: 'detached' }) }
  try {
    await shown(p, sent.at(-2)!)
    await toEnd(p, COMPUTER)
    await leave()
    await isRow(p, channel.id, 'read')
    // One that comes and goes while he reads further up.
    await goto(p, `#/c/${channel.id}`)
    await shown(p, sent.at(-2)!)
    await further(p)
    const gone = await channel.send('Gone again')
    await p.locator(`#m-${gone.id}`).waitFor({ state: 'attached' })
    await gone.delete()
    await p.locator(`#m-${gone.id}`).waitFor({ state: 'detached' })
    await toEnd(p, COMPUTER)
    await leave()
    await isRow(p, channel.id, 'read')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat he marked unread stays so while he is in it, through a restart and a new message', async () => {
  const { channel, last } = await long()
  const { p, away, back } = await open(COMPUTER, `#/c/${channel.id}`)
  try {
    await shown(p, last)
    await toEnd(p, COMPUTER)
    await isRow(p, channel.id, 'read')
    await p.locator(`#m-${last.id} .markdown`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Mark Unread', exact: true }).click()
    await isRow(p, channel.id, 'unread')
    await shown(p, await channel.send('One more'))
    await away()
    await back()
    await p.waitForTimeout(1500)
    await isRow(p, channel.id, 'unread')
    expect(BigInt((await onHub(channel.id))!)).toBeLessThan(BigInt(last.id))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('his own message goes out in another chat (a scheduled one): its row is not drawn unread, not for a frame, unless something unread stood before it', async () => {
  const p = await f.page('desktop')
  // What the hub says of the read comes half a second behind the message.
  await p.routeWebSocket('**/client/events', (ws) => {
    ws.connectToServer().onMessage((raw) => { const late = String(raw).includes('"MESSAGE_ACK"'); setTimeout(() => ws.send(raw), late ? 500 : 0) })
  })
  try {
    const at = await long(), there = await long()
    await f.go(p, `#/c/${there.channel.id}`)
    await shown(p, there.last)
    await isRow(p, there.channel.id, 'read')
    await goto(p, `#/c/${at.channel.id}`)
    await shown(p, at.last)
    await p.evaluate((id) => {
      const w = window as unknown as { __unread: number }
      w.__unread = 0
      const look = () => { if (document.querySelector(`.sidebar [data-nav="${id}"]`)?.classList.contains('unread')) w.__unread++; requestAnimationFrame(look) }
      look()
    }, there.channel.id)
    const due = async (content: string) => {
      const when = Date.now() + 3_000_000
      await reader.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: there.channel.id, content, at: when } })
      await f.hub.schedules.runDue(when)
      return (await f.hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: there.channel.id, content } })).id
    }
    const mine = await due('The weekly summary')
    await expect.poll(() => onHub(there.channel.id)).toBe(mine)
    await p.waitForTimeout(500)
    expect(await p.evaluate(() => (window as unknown as { __unread: number }).__unread)).toBe(0)
    await there.channel.send('Something new')
    await isRow(p, there.channel.id, 'unread')
    await due('And the monthly one')
    await p.waitForTimeout(500)
    await isRow(p, there.channel.id, 'unread')
    expect(await onHub(there.channel.id)).toBe(mine)
  } finally { await p.context().close() }
}, 60_000)

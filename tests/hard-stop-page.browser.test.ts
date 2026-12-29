// The page ends without a word (iOS ends the app, the phone's battery is empty) right after any one of the things it keeps or
// asks while he sends: opened again, what he sent is in the chat once and nothing of it is still under way, or his words
// are in the box where he left them. A round tries some of the places, others each time. HARD_ALL=1: all of them.
import fs from 'node:fs'
import { ChannelType } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold, type Size } from './fold-kit.ts'
import { inTurn } from './helpers.ts'

const ALL = process.env['HARD_ALL'] === '1', LOG = process.env['HARD_LOG']
const log = (line: string) => { if (LOG) fs.appendFileSync(LOG, `${line}\n`) }
let f: Fold, forum: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  forum = (await f.demo.kimaki.guild.channels.create({ name: 'questions', type: ChannelType.GuildForum })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// From `arm` on every write that this device has and every request and answer counts. After the one it is told, nothing of
// this page reaches the device or the hub any more.
const hook = () => {
  const w = window as unknown as { armed?: number; dead?: boolean; steps: string[] }
  w.steps = []
  // What one turn of the page keeps in localStorage goes to the disk as one: there the end comes after the turn.
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { w.dead = true }
  const step = (what: string, turn = false) => {
    if (w.armed === undefined || w.dead) return
    w.steps.push(what)
    if (w.steps.length !== w.armed) return
    if (turn) port2.postMessage(0)
    else w.dead = true
  }
  const { setItem, removeItem } = Storage.prototype
  Storage.prototype.setItem = function (key, value) { if (w.dead) return; setItem.call(this, key, value); if (this === localStorage) step(`keeps ${key}`, true) }
  Storage.prototype.removeItem = function (key) { if (w.dead) return; const had = this.getItem(key) !== null; removeItem.call(this, key); if (this === localStorage && had) step(`drops ${key}`, true) }
  const { transaction } = IDBDatabase.prototype
  IDBDatabase.prototype.transaction = function (stores, mode, options) {
    const made = transaction.call(this, stores, mode, options)
    if (mode === 'readwrite') { if (w.dead) queueMicrotask(() => { try { made.abort() } catch { /* over already */ } }); else made.addEventListener('complete', () => step(`keeps in ${this.name} ${String(stores)}`)) }
    return made
  }
  const asks = window.fetch
  window.fetch = async (input, init) => {
    if (w.dead) return new Promise(() => {})
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const answer = asks(input, init)
    if (method === 'GET') return answer
    const what = `${method} ${new URL(input instanceof Request ? input.url : String(input), location.href).pathname.replace(/\d{15,}/g, ':id').replace(/[0-9a-f]{32}/g, ':up')}`
    step(`asks ${what}`)
    const got = await answer
    step(`hears of ${what}`)
    return w.dead ? new Promise(() => {}) : got
  }
}
const box = (p: Page) => p.locator('.composer textarea').first()
const filesIn = (p: Page) => p.getByRole('button', { name: /^Remove .*\.txt/ }).count()
type Chat = { id: string; own: string }
type Deed = { name: string; ready: (p: Page, chat: Chat, words: string) => Promise<void>; go: (p: Page) => Promise<void>; files: number; edit?: true }
const DEEDS: Deed[] = [
  { name: 'a message', files: 0, ready: async (p, _, words) => box(p).fill(words), go: (p) => box(p).press('Enter') },
  { name: 'a message with two files', files: 2, ready: async (p, _, words) => {
    await p.locator('.composer > input[type=file]').first().setInputFiles(['map.txt', 'tide.txt'].map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.alloc(200_000, name) })))
    await box(p).fill(words)
    await expect.poll(() => filesIn(p)).toBe(2)
  }, go: (p) => box(p).press('Enter') },
  { name: 'an edit', files: 0, edit: true, ready: async (p, _, words) => {
    await p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:edit-last', { detail: location.hash.split('/')[2]?.split('?')[0] })))
    await p.getByRole('textbox', { name: 'Edit message' }).fill(words)
  }, go: (p) => p.getByRole('textbox', { name: 'Edit message' }).press('Enter') },
]

let n = 0
async function sent(size: Size, deed: Deed, at: number) {
  const thread = await f.demo.kimaki.threads.create({ name: `Pier ${++n}` }), words = `The tide is in ${n}`
  await thread.send('Ready')
  const { id: own } = await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: 'The tide is low' })
  const p = await f.page(size), context = p.context()
  await context.addInitScript(hook)
  await f.go(p, `#/c/${thread.id}`)
  await p.reload()
  await box(p).waitFor()
  await p.locator('.message').filter({ hasText: 'The tide is low' }).waitFor()
  await deed.ready(p, { id: thread.id, own }, words)
  await p.waitForTimeout(900)
  await p.evaluate((at) => { (window as unknown as { armed: number }).armed = at }, at)
  await deed.go(p)
  await p.waitForFunction((at) => (window as unknown as { dead?: boolean }).dead || !at, at, { timeout: at ? 4000 : 1 }).catch(() => undefined)
  if (!at) await p.waitForTimeout(2500)
  const steps = await p.evaluate(() => (window as unknown as { steps: string[] }).steps), url = p.url()
  await p.close()
  const q = await context.newPage(), faults: string[] = []
  await q.goto(url)
  await box(q).waitFor()
  const hub = async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: thread.id, content: words } }))
  const pending = () => q.evaluate(() => ({ rows: document.querySelectorAll('.message.sending, .message.pending, .message[data-sending]').length, kept: Object.keys(localStorage).filter((k) => /^outbox:/.test(k) && localStorage.getItem(k) !== '[]').length }))
  const shown = () => q.locator('.message').filter({ hasText: words }).count()
  await expect.poll(async () => (await hub()).length === 1 && (await pending()).rows === 0, { timeout: 6000 }).toBe(true).catch(() => undefined)
  await q.waitForTimeout(500)
  const there = await hub(), drafted = await box(q).inputValue(), left = await pending()
  if (there.length > 1) faults.push(`${there.length} times on the hub`)
  if (there.length && deed.files && JSON.parse(there[0]!.attachments).length !== deed.files) faults.push(`with ${JSON.parse(there[0]!.attachments).length} files`)
  const editing = deed.edit ? await q.getByRole('textbox', { name: 'Edit message' }).inputValue().catch(() => '') : ''
  // An edit is never sent by itself: somebody may have changed the message since. Its row says that it waits here.
  if (!there.length && !(deed.edit ? editing : drafted).includes(words) && !(deed.edit && await q.getByText('Edit saved on this device').count())) faults.push('gone: not on the hub and not in the box')
  if (there.length && drafted.includes(words)) faults.push('sent, and in the box once more')
  if (!there.length && deed.files && await filesIn(q) !== deed.files) faults.push(`in the box with ${await filesIn(q)} files`)
  if (there.length && await filesIn(q)) faults.push('sent, and its files in the box once more')
  if (left.rows) faults.push(`${left.rows} still being sent`)
  if (there.length && await shown() !== 1) faults.push(`shown ${await shown()} times`)
  if (faults.length && process.env['HARD_SHOTS']) await q.screenshot({ path: `${process.env['HARD_SHOTS']}/${deed.name.replaceAll(' ', '-')}-${at}.png` })
  await context.close()
  return { steps, faults }
}

// A new post: made, or its words are in the form; and the form pressed again makes no second one.
async function post(size: Size, at: number) {
  const name = `Lamps ${++n}`, p = await f.page(size), context = p.context(), faults: string[] = []
  const form = (p: Page) => ({ open: () => p.getByRole('button', { name: /New post/i }).first().click(), name: p.getByLabel('Post title'), text: p.getByLabel('First message'), post: p.locator('.forum-new').getByRole('button', { name: 'Post', exact: true }) })
  const made = () => f.hub.twin.prisma.channel.count({ where: { name } })
  await context.addInitScript(hook)
  await f.go(p, `#/c/${forum}`)
  await p.reload()
  const url = p.url()
  await form(p).open()
  await form(p).name.fill(name)
  await form(p).text.fill('Which lamp is out?')
  await p.evaluate((at) => { (window as unknown as { armed: number }).armed = at }, at)
  await form(p).post.click()
  await p.waitForFunction((at) => (window as unknown as { dead?: boolean }).dead || !at, at, { timeout: at ? 4000 : 1 }).catch(() => undefined)
  await p.waitForTimeout(at ? 700 : 2500)
  const steps = await p.evaluate(() => (window as unknown as { steps: string[] }).steps)
  await p.close()
  const q = await context.newPage()
  await q.goto(url)
  await form(q).open()
  const words = await form(q).name.inputValue()
  if (!words && await made() !== 1) faults.push(`gone: ${await made()} posts, and nothing in the form`)
  if (words) {
    await form(q).post.click()
    await form(q).post.waitFor({ state: 'detached', timeout: 8000 }).catch(() => faults.push('pressed again, the form stays'))
    if (await made() !== 1) faults.push(`pressed again, ${await made()} posts`)
  }
  await context.close()
  return { steps, faults }
}

for (const [name, once] of [...DEEDS.map((deed) => [deed.name, (at: number) => sent('phone', deed, at)] as const), ['a new post', (at: number) => post('phone', at)] as const]) test.skipIf(!behaviour)(`the page ends while ${name} goes out`, async () => {
  const { steps, faults } = await once(0)
  log(`== ${name}: ${steps.length}\n${steps.map((s, i) => `   ${i + 1} ${s}`).join('\n')}`)
  expect(faults).toEqual([])
  const found: string[] = [], places = steps.map((_, i) => i + 1)
  for (const at of ALL ? places : inTurn(places, 2)) {
    const { faults } = await once(at)
    if (faults.length) { found.push(`after ${at} (${steps[at - 1]}): ${faults.join('; ')}`); log(found.at(-1)!) }
  }
  expect(found, found.join('\n')).toEqual([])
}, 1_500_000)

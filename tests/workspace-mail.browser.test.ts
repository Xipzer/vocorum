// The check of an email (web/src/WorkspaceMail.tsx): he sees every address and word of what goes out, and only his press
// sends it. The machine is the demo bot; the mails and people are invented, and nothing here can send one.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import type { ItemMail } from '../src/form-types.ts'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const hash = (n: number) => String(n).padStart(64, 'b')
const bots = async (method: string, thread: string, rest: string, body: object) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${thread}/items/${rest}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', 'x-ws-kind': 'email' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}
const words = (day: string) => `Dear Mrs Harbour,\n\nThe parcel for order 4417 came this morning. Two of the five copies were not in it.\n\nCould you send the other two, or refund them? I am at home on ${day}.\n\nKind regards,\nSam Example`
const publish = (thread: string, n: number, more: object = {}) => bots('PUT', thread, 'order', {
  hash: hash(n), mailbox: 'outlook', from: 'sam@example.test', reply_to: 'office@example.test', to: [{ address: 'orders@harbour-books.example', name: 'Harbour Books', new: true }], cc: [{ address: 'lee@example.test', name: 'Lee' }],
  subject: 'Order 4417, two copies missing', text: words(n === 1 ? 'Thursday' : 'Friday'), quote: true, why: 'I am not sure of the day.', answers: { from: 'orders@harbour-books.example', at: '2026-12-20T10:00:00Z', subject: 'Your order' },
  attachments: [{ name: 'delivery-note.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 note').toString('base64') }], ...more,
})
const mail = async (thread: string) => (await f.hub.workspace.mail.of(thread)).get('order') as ItemMail
async function session(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  await thread.send('I wrote to the shop.')
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.machine)
  return thread
}

beforeAll(async () => { if (ready && behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const pane = (p: Page) => p.locator('.workspace-pop')
const button = (p: Page, name: string) => pane(p).getByRole('button', { name, exact: true })

for (const [name, size, touch] of [['desktop', { width: 1440, height: 900 }, false], ['phone', { width: 440, height: 956 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: the draft is shown whole, and one press sends it once`, async () => {
    const work = await session(`Shop ${name}`)
    await publish(work.id, 1)
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      await f.go(p, `#/c/${work.id}`)
      const row = p.locator('.sidebar [data-thread-row]', { hasText: `Shop ${name}` }).first()
      if (!touch) await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('waiting')
      const card = p.locator('.ws-card')
      expect(await card.innerText()).toMatch(/Email draft[\s\S]*Email in the Workspace/)
      expect(await card.innerText()).not.toMatch(/harbour|4417/i)
      await press(card.getByRole('button', { name: 'Open' }))
      const text = pane(p).locator('.wsm')
      await expect.poll(() => text.innerText()).toContain('at home on Thursday')
      const all = await text.innerText()
      for (const part of ['orders@harbour-books.example', 'Harbour Books', 'New address', 'lee@example.test', 'sam@example.test', 'office@example.test', 'Not the sender', 'Order 4417, two copies missing', 'I am not sure of the day.', 'Outlook adds the earlier email below this.', 'delivery-note.pdf']) expect(all).toContain(part)
      expect(all).not.toContain('Not the address that wrote')
      // Its words can be read where its Send stands, also in the phone's sheet.
      expect(await text.locator('.wsm-scroll').evaluate((el) => el.clientHeight)).toBeGreaterThan(300)
      if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/mail-${name}-${engine}.png` })
      // Nothing of it wider than the pane, and the decision always in view.
      expect(await text.locator('.wsm-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      const edge = await pane(p).evaluate((el) => el.getBoundingClientRect().bottom)
      for (const b of ['Send email', 'Ask for a change', 'Do not send']) expect((await button(p, b).evaluate((el) => el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(edge)
      let sent = 0
      p.on('request', (r) => { if (r.url().endsWith('/order/email') && r.postData()?.includes('"send"')) sent++ })
      if (touch) await button(p, 'Send email').tap()
      else await button(p, 'Send email').dblclick()
      await expect.poll(() => text.innerText()).toContain('Being sent')
      expect([sent, await button(p, 'Send email').count(), (await mail(work.id)).state]).toEqual([1, 0, 'sending'])
      await bots('POST', work.id, 'order/email/claim', { v: 1, hash: hash(1), claim: 'claim-one' })
      await bots('POST', work.id, 'order/email', { v: 1, hash: hash(1), claim: 'claim-one', state: 'sent' })
      await expect.poll(() => text.innerText()).toContain('Handed to Outlook')
      expect(await pane(p).locator('.wsm-foot').count()).toBe(0)
      if (!touch) await expect.poll(() => row.getAttribute('data-thread-activity')).toBe(null)
      await press(p.locator('.wsp-title'))
      await expect.poll(() => p.locator('.wsl-sheet .wsl-row', { hasText: 'Order 4417' }).innerText()).toMatch(/Sent[\s\S]*Email/)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('asked for a change, the draft cannot be sent; the new one is a new press', async () => {
  const work = await session('Change')
  await publish(work.id, 1)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${work.id}?w=order`)
    await button(p, 'Ask for a change').click()
    await p.keyboard.type('Say Friday')
    // Refused: the words are there still, also after a look at another chat.
    let refused = true, answer = () => {}
    const written = new Promise<void>((done) => { answer = done })
    await p.route('**/workspace/order/email', async (r) => refused && r.request().postData()?.includes('"change"') ? (await written, r.fulfill({ status: 403, json: { error: 'Not now' } })) : r.fallback())
    await button(p, 'Ask the agent').click()
    // What he writes on while it is on its way stays as well.
    await p.getByLabel('What to change').fill('Say Friday at noon')
    answer()
    await expect.poll(() => pane(p).innerText()).toContain('Not now')
    refused = false
    await f.go(p, `#/c/${f.demo.website.id}`)
    await f.go(p, `#/c/${work.id}?w=order`)
    await button(p, 'Ask for a change').click()
    expect(await p.getByLabel('What to change').inputValue()).toBe('Say Friday at noon')
    await p.getByLabel('What to change').fill('Say Friday')
    await button(p, 'Ask the agent').click()
    await expect.poll(() => pane(p).innerText()).toContain('You asked for a change: Say Friday')
    expect([await button(p, 'Send email').count(), await button(p, 'Do not send').count()]).toEqual([0, 1])
    await publish(work.id, 2)
    await expect.poll(() => pane(p).innerText()).toContain('at home on Friday')
    // It came under his pointer: for a moment it takes no press.
    await expect.poll(() => button(p, 'Send email').isEnabled()).toBe(true)
    // An earlier draft can be read, not sent.
    await button(p, 'Older version').click()
    await expect.poll(() => pane(p).innerText()).toContain('at home on Thursday')
    expect(await button(p, 'Send email').count()).toBe(0)
    await button(p, 'Open the newest').click()
    await button(p, 'Do not send').click()
    await expect.poll(() => pane(p).innerText()).toContain('Not sent, as you decided.')
    expect((await mail(work.id)).state).toBe('refused')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an answer that goes to another address than the one that wrote is marked; a newer reply is read before the next press', async () => {
  const work = await session('Elsewhere')
  await publish(work.id, 1, { answers: { from: 'Harbour Books <shop@harbour-books.example>', at: '2026-12-20T10:00:00Z', subject: 'Your order' } })
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${work.id}?w=order`)
    await expect.poll(() => pane(p).innerText()).toContain('Not the address that wrote to you')
    await button(p, 'Send email').click()
    await expect.poll(async () => (await mail(work.id)).state).toBe('sending')
    await bots('POST', work.id, 'order/email', { v: 1, hash: hash(1), state: 'waiting', note: 'Harbour Books has written again.' })
    await expect.poll(() => pane(p).innerText()).toContain('Harbour Books has written again.')
    await button(p, 'Send email').click()
    await expect.poll(async () => (await mail(work.id)).state).toBe('sending')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a press that was on its way as a newer reply showed does not send', async () => {
  const work = await session('Just then')
  await publish(work.id, 1)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${work.id}?w=order`)
    await expect.poll(() => button(p, 'Send email').isEnabled()).toBe(true)
    // He presses in the very moment it shows.
    await p.evaluate(() => {
      new MutationObserver((_, o) => {
        if (!document.querySelector('.wsm-says')) return
        o.disconnect()
        ;[...document.querySelectorAll<HTMLElement>('.wsm-foot button')].find((b) => b.textContent === 'Send email')!.click()
        document.body.dataset['pressed'] = 'yes'
      }).observe(document.body, { childList: true, subtree: true })
    })
    await bots('POST', work.id, 'order/email', { v: 1, hash: hash(1), state: 'waiting', note: 'Harbour Books has written again.' })
    await expect.poll(() => p.evaluate(() => document.body.dataset['pressed'])).toBe('yes')
    await expect.poll(() => button(p, 'Send email').isEnabled()).toBe(true)
    expect((await mail(work.id)).state).toBe('waiting')
    await button(p, 'Send email').click()
    await expect.poll(async () => (await mail(work.id)).state).toBe('sending')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one that may have gone asks what he found, and offers no Send', async () => {
  const work = await session('Unsure')
  await publish(work.id, 1)
  const p = await f.page({ width: 440, height: 956 }, { theme: 'light' }, { touch: true, ios: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${work.id}?w=order`)
    await button(p, 'Send email').tap()
    await expect.poll(async () => (await mail(work.id)).state).toBe('sending')
    await bots('POST', work.id, 'order/email/claim', { v: 1, hash: hash(1), claim: 'claim-one' })
    await bots('POST', work.id, 'order/email', { v: 1, hash: hash(1), claim: 'claim-one', state: 'unsure' })
    await expect.poll(() => pane(p).innerText()).toContain('This may have been sent. Look in Sent in Outlook')
    expect(await button(p, 'Send email').count()).toBe(0)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/mail-unsure-${engine}.png` })
    await button(p, 'It was sent').tap()
    await expect.poll(() => pane(p).innerText()).toContain('Handed to Outlook')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one nobody confirmed for two minutes says so, and he can say it was sent with its machine away', async () => {
  const work = await session('Late')
  await publish(work.id, 1)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${work.id}?w=order`)
    await button(p, 'Send email').click()
    await expect.poll(() => pane(p).innerText()).toContain('Being sent')
    expect(await button(p, 'It was sent').count()).toBe(0)
    await bots('POST', work.id, 'order/email/claim', { v: 1, hash: hash(1), claim: 'claim-one' })
    await f.hub.store.db.execute({ sql: 'UPDATE workspace_mail SET pressed=? WHERE thread=?', args: [Date.now() - 121_000, work.id] })
    f.demo.workspaceAnswer.silent = true
    await p.reload()
    await expect.poll(() => pane(p).innerText()).toContain('Not confirmed yet')
    await button(p, 'It was sent').waitFor()
    expect(await button(p, 'It was not sent').count()).toBe(0)
    await f.hub.store.db.execute({ sql: 'UPDATE workspace_mail SET pressed=? WHERE thread=?', args: [Date.now() - 301_000, work.id] })
    await p.reload()
    await button(p, 'It was not sent').waitFor()
    await button(p, 'It was sent').click()
    await expect.poll(() => pane(p).innerText(), { timeout: 15_000 }).toContain('Handed to Outlook')
  } finally { f.demo.workspaceAnswer.silent = false; await p.context().close() }
}, 60_000)

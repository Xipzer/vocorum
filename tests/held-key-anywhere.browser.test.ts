// A held Enter or Space presses a control once, anywhere in the app (own-press.ts: one listener). Each
// case here is a control that took the key's repeats as presses of its own: a bot's button under a
// message and on a Resume row sent its choice again each time the answer came back; a waiting agent's
// choice and a hub request's Deny tried again each time they failed; the mic started a recording and
// then pressed what took its place; a queued message's Remove on a desktop asked again and again. The
// update dialog's case is in app-update.browser.test.ts; what a held key still does (a field's typing,
// a control that steps) is in own-press.browser.test.ts. Last, a press whose key-up never came: it
// stops counting, so what an assistive technology presses later is not refused.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor, wholeState } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// A key held on the control: its first down is the press, the rest are the repeats a held key sends.
// Long enough for an answer to come back and the control to stand as it was.
async function hold(p: Page, on: Locator, key: 'Enter' | ' ' = 'Enter') {
  await on.focus()
  await p.keyboard.down(key)
  for (let i = 0; i < 12; i++) { await p.waitForTimeout(60); await p.keyboard.down(key) }
  await p.keyboard.up(key)
  await p.waitForTimeout(250)
}
// The POST requests to a path, as the page makes them.
function posts(p: Page, path: RegExp) {
  const seen: string[] = []
  p.on('request', (r) => { if (r.method() === 'POST' && path.test(new URL(r.url()).pathname)) seen.push(new URL(r.url()).pathname) })
  return seen
}
const button = (custom_id: string, label: string, style = 1) => ({ type: 2, style, label, custom_id })
const row = (...components: object[]) => ({ type: 1, components })

test.skipIf(!ready)('a bot\'s button under a message: held, Enter sends its choice once, and so does Space', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    // The bot answers and leaves its buttons as they were.
    await p.route('**/client/interactions', (r) => r.fulfill({ json: { acknowledged: true } }))
    const sent = posts(p, /^\/client\/interactions$/)
    const m = await f.demo.thread.send({ content: 'zz-held-button', components: [row(button('held:publish', 'Publish'), button('held:wait', 'Wait', 2))] as never })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const publish = p.locator(`#m-${m.id}`).getByRole('button', { name: 'Publish', exact: true })
    await publish.waitFor()
    await hold(p, publish)
    expect(sent).toHaveLength(1)
    // Space presses as it comes up, once, however long it was down.
    await hold(p, publish, ' ')
    expect(sent).toHaveLength(2)
    // A new press is a new choice.
    await publish.focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => sent.length).toBe(3)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a Resume row: held, Enter resumes the run once', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await p.route('**/client/interactions', (r) => r.fulfill({ json: { acknowledged: true } }))
    const sent = posts(p, /^\/client\/interactions$/)
    await f.demo.thread.send('Checking the commits for the notes.')
    const m = await f.demo.thread.send({ content: '-# ✗ ECONNREFUSED: Unable to connect. Is the computer able to access the url?', components: [row(button('run-resume:a7:network', 'Resume'))] as never })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const resume = p.locator(`#m-${m.id}`).getByRole('button', { name: 'Resume', exact: true })
    await resume.waitFor()
    await hold(p, resume)
    expect(sent).toHaveLength(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a waiting agent\'s choice, in Agents and on a thread\'s card: held on a bot that does not answer, Enter asks once', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const since = new Date(Date.now() - 180_000).toISOString()
    const sessions = [{ id: f.demo.thread.id, title: 'Publish the preview', state: 'waiting', since, ask: { text: 'Publish the preview now?', messageId: '102', choices: [{ customId: 'publish', label: 'Publish', style: 1 }] } }]
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [], sessions } }))
    await p.route('**/client/interactions', (r) => r.fulfill({ json: { acknowledged: false } }))
    const sent = posts(p, /^\/client\/interactions$/)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.agents-button').click()
    const choice = p.locator('.agents-panel .ov-item', { hasText: 'Publish the preview' }).getByRole('button', { name: 'Publish', exact: true })
    await choice.waitFor()
    await hold(p, choice)
    expect(sent).toHaveLength(1)
    await p.keyboard.press('Escape')
    // The same question on the thread's card in Threads.
    await p.locator('.chat-header button[aria-label="Threads"]').click()
    const card = p.locator(`.panel-thread[data-thread="${f.demo.thread.id}"]`).getByRole('button', { name: 'Publish', exact: true })
    await card.waitFor()
    await hold(p, card)
    expect(sent).toHaveLength(2)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a hub request: held on a Deny that fails, Enter asks once', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const request = { id: '399', status: 'pending', origin: 'fixture', summary: 'Add a second account', created_at: Date.now(), expires_at: Date.now() + 600_000 }
    await p.route('**/client/state', async (r) => {
      const response = await wholeState(r)
      await r.fulfill({ response, json: { ...(await response.json()), hub_owner: true } })
    })
    await p.route('**/client/requests', (r) => r.fulfill({ json: { requests: [request] } }))
    await p.route('**/client/requests/399/deny', (r) => r.fulfill({ status: 500, json: { error: 'The hub could not write the decision.' } }))
    const sent = posts(p, /^\/client\/requests\/399\/deny$/)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').first().click()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('tab', { name: 'For you' }).click()
    const deny = panel.locator('.request-card').getByRole('button', { name: 'Deny', exact: true })
    await deny.waitFor()
    await hold(p, deny)
    expect(sent).toHaveLength(1)
    await panel.locator('.request-card [role=alert]').waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('the composer: held on the mic, Enter starts one recording and sends nothing; held on Send, it sends once', async () => {
  const p = await f.page({ width: 1024, height: 768 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    // A microphone of the page's own (a tone), counted: no device, no permission.
    await p.addInitScript(() => {
      const w = window as unknown as { micAsked: number }
      w.micAsked = 0
      navigator.mediaDevices.getUserMedia = async () => {
        w.micAsked++
        const audio = new AudioContext(), tone = audio.createOscillator(), out = audio.createMediaStreamDestination()
        tone.connect(out); tone.start()
        return out.stream
      }
    })
    const sent = posts(p, /^\/client\/channels\/\d+\/messages$/)
    const files = posts(p, /^\/client\/(attachments|uploads?)\b/)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const mic = p.getByRole('button', { name: 'Record a voice message' })
    await mic.waitFor()
    // The recording itself is Chromium's here, as in the voice tests: the page's own tone is not a microphone to WebKit.
    const asked = engine === 'chromium' ? 1 : 0
    if (asked) {
      await hold(p, mic)
      expect(await p.evaluate(() => (window as unknown as { micAsked: number }).micAsked)).toBe(1)
      expect([sent, files]).toEqual([[], []])
      // Still recording: nothing pressed what took the mic's place. Escape drops it.
      await p.locator('.composer [aria-label="Send voice message"]').waitFor()
      await p.keyboard.press('Escape')
      await mic.waitFor()
    }
    await p.locator('.composer textarea').fill('zz-held-send')
    await hold(p, p.locator('.composer').getByRole('button', { name: 'Send', exact: true }))
    expect(sent).toHaveLength(1)
    expect(await p.evaluate(() => (window as unknown as { micAsked: number }).micAsked)).toBe(asked)
  } finally { await p.context().close() }
}, 90_000)

// A thread with five messages waiting in its agent's queue, as its bot reports them.
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
async function queued(name: string) {
  const t = await f.demo.kimaki.threads.create({ name })
  await t.send('Batch 1 is in.')
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(t.id)?.sendChoice === true)
  const report = async (seq: number, ids: number[]) => {
    const from = { kind: 'agent', name: 'Relay (Bridge)' }
    expect((await fromBot(`/hub/queues/${t.id}`, 'PUT', { seq, merge_auto: false, left: [], sleep: null, items: ids.map((n) => ({ id: `q-${n}`, from, text: `Queued line ${n}`, queuedAt: Date.now() - (300 - n) * 1000 })) })).status).toBe(200)
    await f.hub.events.flush()
  }
  await report(1, [1, 2, 3, 4, 5])
  return { id: t.id, report }
}
const removals = (p: Page, thread: string) => {
  const seen: string[] = []
  p.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === `/client/threads/${thread}/queue/actions`) seen.push(String((r.postDataJSON() as { item?: string; action?: string }).action) + ' ' + String((r.postDataJSON() as { item?: string }).item)) })
  return seen
}

test.skipIf(!ready)('a queued message\'s Remove on a desktop: held, Enter opens the question and answers nothing; a new one removes that message once, and no other', async () => {
  const q = await queued('Held remove')
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const sent = removals(p, q.id)
    // The agent does as asked, in its own time: the message leaves its queue a moment later, and the row
    // goes while the key is still down.
    let gone = false
    p.on('request', (r) => { if (!gone && r.method() === 'POST' && r.url().endsWith('/queue/actions')) { gone = true; setTimeout(() => void q.report(2, [1, 3, 4, 5]), 300) } })
    await f.go(p, `#/c/${q.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.locator('.send-strip .strip-count').click()
    const rows = p.locator('.wait-panel[data-open] .queue-row')
    await rows.first().waitFor()
    const remove = rows.nth(1).locator('button[aria-label=Remove]')
    await rows.nth(1).hover()
    await hold(p, remove)
    await p.getByRole('alertdialog').waitFor()
    await p.waitForTimeout(400)
    expect(sent).toEqual([])
    await p.keyboard.press('Enter')
    await expect.poll(() => rows.count()).toBe(4)
    expect(sent).toEqual(['remove q-2'])
    // The keyboard is not on another row's button.
    expect(await p.evaluate(() => Boolean(document.activeElement?.closest('.queue-actions')))).toBe(false)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a press whose key-up never came stops counting: a later press with no key and no pointer is taken', async () => {
  const q = await queued('Stale press')
  const p = await f.page({ width: 1024, height: 768 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const sent = removals(p, q.id)
    await f.go(p, `#/c/${q.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.locator('.send-strip .strip-count').tap()
    const row = p.locator('.wait-panel[data-open] .queue-row').nth(1)
    await row.waitFor()
    // Enter goes down in the box, and its key-up never reaches the page (an input method, a system sheet).
    await p.locator('.composer textarea').first().evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await holdRow(row)
    const item = p.locator('.sheet-layer .sheet-item', { hasText: 'Delete' }).first()
    await item.waitFor()
    await p.waitForTimeout(1100)
    // What an assistive technology does: a click with no key and no pointer.
    const press = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }))
    await item.evaluate(press)
    await p.locator('.sheet-layer .sheet-title', { hasText: 'Delete from queue?' }).waitFor()
    await p.locator('.sheet-layer', { has: p.locator('.sheet-title', { hasText: 'Delete from queue?' }) }).locator('.sheet-answer', { hasText: 'Delete' }).evaluate(press)
    await expect.poll(() => sent).toEqual(['remove q-2'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('Space held on a link goes on scrolling the chat: Space never presses a link', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Held space' })
  for (let i = 0; i < 40; i++) await t.send(`Line ${i} of filler text that takes some room in the history so it scrolls.\nSecond line ${i}.`)
  await t.send('See https://example.test/held-link for the notes.')
  for (let i = 40; i < 44; i++) await t.send(`Line ${i} after the link.`)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${t.id}`)
    const link = p.locator('.message a[href*="held-link"]').first()
    await link.waitFor()
    // How far down the chat's history is scrolled.
    const at = () => p.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 50 && e.querySelector('.message'))
      return el ? Math.round(el.scrollTop) : -1
    })
    await link.focus()
    const before = await at()
    // Shift+Space scrolls up a page; held, page after page.
    await p.keyboard.down('Shift')
    await p.keyboard.down(' ')
    await expect.poll(at).toBeLessThan(before)
    await p.waitForTimeout(300)
    const afterOne = await at()
    for (let i = 0; i < 12; i++) { await p.keyboard.down(' '); await p.waitForTimeout(60) }
    await p.keyboard.up(' ')
    await p.keyboard.up('Shift')
    await p.waitForTimeout(300)
    expect(afterOne - (await at())).toBeGreaterThan(200)
  } finally { await p.context().close() }
}, 120_000)

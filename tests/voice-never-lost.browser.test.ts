// A voice note is never lost (docs/never-lost.md): the app's part. It waits in the chat while the hub is away and goes once.
// Each step here waits for what it needs to have happened, with room for a machine running every
// other browser test beside it; none waits a set time for the app.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { LOGIN, visit } from './helpers.ts'
import { browser, demo, hub, origin, pair, ready, t, voiceHub, watchMedia } from './voice-kit.ts'

voiceHub()

const LONG = { timeout: 90_000 }

// VOICE_OLDER=1 with VOICE_TEST_WEB: that build is from before this (a note the hub did not answer
// waited in the message box as unsent, for Retry), for its stills beside this tree's.
const older = process.env['VOICE_OLDER'] === '1'

/** A message on its way to #website, and one the hub is told of before its files are up. */
const toHub = () => new RegExp(`/client/channels/${demo.website.id}/messages(/when-uploaded)?$`)
// A paired page on #website, the sends of voice notes it makes (as posted), what it told the hub of before the note
// was up (`told`: the hub sends that one by itself too) and its uploads.
// `hears`: whether the hub's live events reach the page (false: as when the hub is away).
async function noteSender(viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport })
  const line = { hears: true }
  await context.routeWebSocket('**/client/events', (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((m) => server.send(m))
    server.onMessage((m) => { if (line.hears) ws.send(m) })
  })
  await context.addInitScript(watchMedia)
  const p = await context.newPage()
  await pair(p)
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  type Sent = { nonce?: string; enforce_nonce?: boolean; attachmentIds?: string[] }
  const sends: Sent[] = [], told: Sent[] = [], uploads: string[] = []
  p.on('request', (r) => {
    const at = new URL(r.url()).pathname
    if (r.method() === 'POST' && at === `/client/channels/${demo.website.id}/messages`) sends.push(r.postDataJSON())
    if (r.method() === 'POST' && at === `/client/channels/${demo.website.id}/messages/when-uploaded`) told.push(r.postDataJSON())
    if (r.method() === 'POST' && at === '/client/uploads/parts') uploads.push(at)
  })
  // A note is sent only with something in it: on a starved machine the encoder can be behind the
  // clock, so the recording ends when it has heard enough, not after a time.
  const record = async () => {
    const before = await p.evaluate(() => window.mediaWatch.heard())
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await p.locator('.recording-label').waitFor(LONG)
    await p.waitForFunction((n) => window.mediaWatch.heard() >= n + 4096, before, LONG)
    await p.keyboard.press('Enter')
  }
  // The hub's messages in #website sent under this nonce, and how many recordings the device keeps.
  const posted = (nonce: string) => p.evaluate(async ([id, n]) => ((await (await fetch(`/client/channels/${id}/messages?limit=50`)).json()) as { messages: Array<{ nonce?: string }> }).messages.filter((m) => m.nonce === n).length, [demo.website.id, nonce] as const)
  const kept = () => p.evaluate(() => new Promise<number>((done, fail) => {
    const open = indexedDB.open('vocorum-voice-drafts')
    open.onerror = () => fail(open.error)
    open.onsuccess = () => { const count = open.result.transaction('drafts').objectStore('drafts').count(); count.onsuccess = () => done(count.result) }
  }))
  return { context, p, line, sends, told, uploads, record, posted, kept, box: p.getByRole('group', { name: 'Voice recording' }), waiting: p.locator('.message.waiting'), failed: p.locator('.message.unsent') }
}

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready || older)(`only the waiting recording resumes beside damaged notes (${theme})`, async () => {
  const { context, p, sends, record, posted, kept, waiting } = await noteSender()
  try {
    let offline = true
    await p.route(toHub(), route =>
      offline && route.request().method() === 'POST' ? route.abort('connectionreset') : route.fallback())
    await record()
    await waiting.locator('.send-waiting').waitFor(LONG)
    const original = sends[0]!.nonce!
    const count = await p.evaluate(theme => new Promise<number>((resolve, reject) => {
      localStorage.setItem('theme', theme)
      const db = indexedDB.open('vocorum-voice-drafts')
      db.onsuccess = () => {
        const tx = db.result.transaction('drafts', 'readwrite')
        const table = tx.objectStore('drafts'), rows = table.getAll()
        const damaged = [{ wanted: 'false' }, { delivery: 'wrong' }, { failed: 'refused' }, { nonce: 'broken' }]
        rows.onsuccess = () => {
          const d = rows.result[0]
          for (const [i, change] of damaged.entries()) {
            const nonce = change.nonce ?? String(i + 1)
            table.put({ ...d, ...change, nonce, key: d.key.slice(0, -d.nonce.length) + nonce })
          }
        }
        tx.oncomplete = () => resolve(damaged.length)
        tx.onabort = () => reject(tx.error)
      }
    }), theme)
    const resume = p.url()
    await p.goto('about:blank')
    offline = false
    await p.goto(resume)
    await expect.poll(() => posted(original), { timeout: 5000 }).toBe(1)
    await expect.poll(kept).toBe(count)
    expect([...new Set(sends.map(s => s.nonce))]).toEqual([original])
  } finally { await context.close() }
})

test.skipIf(!ready || older)('a live viewer change interrupts recording without dispatch or cross-viewer restore', async () => {
  const {context,p,sends,kept} = await noteSender()
  try {
    const {rewriteState} = await import('./helpers.ts')
    let other = false
    await rewriteState(p, s => other ? {...s,me:{...s.me,id:'1234567'}} : s)
    await p.addInitScript(() => {
      const Socket = window.WebSocket
      window.WebSocket = class extends Socket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          if (String(url).includes('/client/events')) Object.assign(window,{disconnect:()=>this.close()})
        }
      }
    })
    await p.reload()
    const thread = p.url(), box = p.locator('.composer textarea')
    await box.waitFor()
    const change = async () => {
      other = !other
      await p.evaluate(() => (window as unknown as {disconnect():void}).disconnect())
      await expect.poll(() => p.evaluate(() => location.hash),{timeout:5000}).toBe('#/channels')
      await p.evaluate(url => { location.hash = new URL(url).hash },thread)
      await box.waitFor()
    }
    await p.getByRole('button',{ name: 'Record a voice message' }).click()
    await p.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, LONG)
    await change()
    await expect.poll(kept).toBe(1)
    expect(await p.getByRole('group',{name:'Voice recording'}).count()).toBe(0)
    await change()
    await p.getByRole('group',{name:'Voice recording'}).waitFor({timeout:5000})
    expect(sends).toEqual([])
  } finally { await context.close() }
})

test.skipIf(!ready || older)('a note whose file the hub lost goes up again from this device and is sent, by itself', async () => {
  const { context, p, sends, uploads, record, posted, kept, box, waiting, failed } = await noteSender()
  try {
    // What a machine going down can leave: the upload was answered, and the file is empty.
    let emptied = 0
    // The hub could not be told of the message ahead: the page sends it.
    await p.route('**/messages/when-uploaded', (route) => route.fulfill({ status: 503, json: { message: 'Not now' } }))
    await p.route('**/client/uploads/parts/*/done', async (route) => {
      const response = await route.fetch(), file = (await response.json()) as { id: string; filename: string }
      if (!emptied++) fs.writeFileSync(path.join(t.paths.attachments, file.id, file.filename), '')
      await route.fulfill({ response, json: file })
    })
    await record()
    await expect.poll(() => sends.length, LONG).toBe(2)
    await expect.poll(kept, LONG).toBe(0)
    // Refused once (file-gone), uploaded again, sent again under the same nonce with the new file.
    expect(uploads.length).toBe(2)
    expect(sends[0]!.nonce).toBeTruthy()
    expect(sends[1]).toMatchObject({ nonce: sends[0]!.nonce, enforce_nonce: true })
    expect(sends[1]!.attachmentIds).not.toEqual(sends[0]!.attachmentIds)
    expect(await posted(sends[0]!.nonce!)).toBe(1)
    expect([await box.count(), await waiting.count(), await failed.count()]).toEqual([0, 0, 0])
  } finally { await context.close() }
}, 300_000)

test.skipIf(!ready || older)('the answer to a send is lost: the hub\'s own word that it has the note ends it, with no second send', async () => {
  const { context, p, sends, told, record, posted, kept, box, waiting, failed } = await noteSender()
  try {
    await p.route(toHub(), async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await route.fetch()
      // The hub's live event for it reaches the page first: its copy takes the sending row's place.
      await p.locator('.message.sending').waitFor({ state: 'detached', ...LONG })
      await route.abort('connectionreset')
    })
    const lost = p.waitForEvent('requestfailed', { predicate: (r) => r.method() === 'POST' && toHub().test(r.url()), ...LONG })
    await record()
    await lost
    await expect.poll(kept, LONG).toBe(0)
    // Told of once, and at most once sent by the page as it came up: nothing goes again after that.
    expect(told.length).toBe(1)
    expect(sends.length).toBeLessThanOrEqual(1)
    expect(await posted(told[0]!.nonce!)).toBe(1)
    expect([await box.count(), await waiting.count(), await failed.count()]).toEqual([0, 0, 0])
  } finally { await context.close() }
}, 300_000)

test.skipIf(!ready)('the hub is away: the note waits in the chat as a message, the next can be recorded, and both go by themselves, each once', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const { context, p, line, sends, told, uploads, record, posted, kept, box, waiting, failed } = await noteSender(view === 'phone' ? { width: 390, height: 800 } : undefined)
    try {
      // The hub posts the first send, and neither its answer nor its live event arrives; after that it cannot be reached.
      let hub: 'answer lost' | 'down' | 'up' = 'answer lost'
      await p.route(toHub(), async (route) => {
        if (route.request().method() !== 'POST' || hub === 'up') return route.fallback()
        if (hub === 'answer lost') { hub = 'down'; await route.fetch() }
        await route.abort('connectionreset')
      })
      line.hears = false
      await record()
      if (older) {
        await box.locator('.error-note-text', { hasText: 'Voice note not sent' }).waitFor(LONG)
      } else {
        // In the chat, as the message it is: dimmed, a clock and "Waiting to send", nothing red, no notice, nothing in the box.
        await waiting.locator('.send-waiting').getByText('Waiting to send', { exact: true }).waitFor(LONG)
        expect(await waiting.locator('.voice-message').count()).toBe(1)
        expect([await box.count(), await failed.count(), await p.locator('.snackbar').count()]).toEqual([0, 0, 0])
      }
      // Stills of the note waiting, in both themes, when NEVER_LOST_SHOTS names a folder.
      if (process.env['NEVER_LOST_SHOTS']) {
        for (const theme of ['', '-dark']) {
          await p.evaluate((dark) => { if (dark) document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, Boolean(theme))
          await p.screenshot({ path: path.join(process.env['NEVER_LOST_SHOTS'], `${older ? 'before' : 'after'}-voice-waiting-${view}${theme}.png`), animations: 'disabled' })
        }
      }
      if (older) continue
      expect(await kept()).toBe(1)
      // What can be done with it: beside its line on a wide screen, in the row's sheet on a phone.
      if (view === 'phone') {
        expect(await waiting.getByRole('button', { name: 'Retry', exact: true }).isVisible()).toBe(false)
        await waiting.locator('.send-waiting-text').click()
        const sheet = p.locator('.sheet-layer')
        for (const label of ['Retry', 'Save Audio', 'Delete']) await sheet.getByText(label, { exact: true }).waitFor()
        if (process.env['NEVER_LOST_SHOTS']) await p.screenshot({ path: path.join(process.env['NEVER_LOST_SHOTS'], 'after-voice-waiting-sheet-phone.png'), animations: 'disabled' })
        await p.keyboard.press('Escape')
        await sheet.waitFor({ state: 'detached' })
      } else {
        for (const name of ['Retry', 'Save Audio', 'Delete']) expect(await waiting.getByRole('button', { name, exact: true }).count()).toBe(1)
      }
      // The box is free: a second note is recorded while the first waits, and waits after it.
      await record()
      await expect.poll(() => waiting.count(), LONG).toBe(2)
      // Its row is drawn a moment before the device has written it down.
      await expect.poll(kept, LONG).toBe(2)
      // The hub is back: nobody presses anything.
      hub = 'up'
      line.hears = true
      await expect.poll(kept, LONG).toBe(0)
      await expect.poll(() => waiting.count()).toBe(0)
      expect(await failed.count()).toBe(0)
      // Each note was one upload and is one message, however often it was sent; the first went first.
      const all = [...told, ...sends], nonces = [...new Set(all.map((s) => s.nonce!))]
      expect(nonces.length).toBe(2)
      expect(all.every((s) => s.enforce_nonce === true)).toBe(true)
      expect(all.filter((s) => s.nonce === nonces[0]).length).toBeGreaterThan(1)
      expect(uploads.length).toBe(2)
      for (const nonce of nonces) expect(await posted(nonce)).toBe(1)
      const order = await p.evaluate(async ([id, ns]) => ((await (await fetch(`/client/channels/${id}/messages?limit=50`)).json()) as { messages: Array<{ id: string; nonce?: string }> }).messages.filter((m) => ns.includes(m.nonce ?? '')).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).map((m) => m.nonce), [demo.website.id, nonces] as const)
      expect(order).toEqual(nonces)
    } finally { await context.close() }
  }
}, 480_000)

test.skipIf(!ready || older)('a note that waits goes at the app\'s next start, whichever chat is open; one the hub refused stays, failed, until Retry', async () => {
  const { context, p, line, sends, told, record, posted, kept, waiting, failed } = await noteSender()
  try {
    let hub: 'down' | 'up' = 'down'
    await p.route(toHub(), (route) => (route.request().method() !== 'POST' || hub === 'up' ? route.fallback() : route.abort('connectionreset')))
    line.hears = false
    await record()
    await waiting.getByText('Waiting to send', { exact: true }).waitFor(LONG)
    // It can say so before the hub was asked the first time.
    await expect.poll(() => (told[0] ?? sends[0])?.nonce, LONG).toBeTruthy()
    const nonce = (told[0] ?? sends[0])!.nonce!
    // A reload shows it again, waiting, where it was sent.
    await p.reload()
    await waiting.getByText('Waiting to send', { exact: true }).waitFor(LONG)
    // He goes elsewhere and the app starts again there, with the hub back.
    await visit(p, `${origin}/#/c/${demo.thread.id}`)
    hub = 'up'
    line.hears = true
    await p.reload()
    await expect.poll(kept, LONG).toBe(0)
    expect(await posted(nonce)).toBe(1)
    // A send the hub refuses is not sent again by itself: it stays, failed and red, with the reason.
    await p.unroute(toHub())
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    await p.route(toHub(), (route) => (route.request().method() !== 'POST' ? route.fallback() : route.fulfill({ status: 403, json: { message: 'You cannot send here' } })))
    const tries = sends.length
    await record()
    // (No permission is a cause we know, said our way: failure.ts reasonFor.)
    await failed.getByText(/: You can’t post here\.$/).waitFor(LONG)
    expect(await waiting.count()).toBe(0)
    // Longer than the first wait before a resend (1 s): none comes. (A slow machine cannot fail this.)
    await p.waitForTimeout(2500)
    expect(sends.length).toBe(tries + 1)
    await p.unroute(toHub())
    await failed.getByRole('button', { name: 'Retry', exact: true }).click()
    await failed.waitFor({ state: 'detached', ...LONG })
    await expect.poll(kept, LONG).toBe(0)
    expect(sends.at(-1)!.nonce).toBe(sends.at(-2)!.nonce)
    expect(await posted(sends.at(-1)!.nonce!)).toBe(1)
  } finally { await context.close() }
}, 300_000)

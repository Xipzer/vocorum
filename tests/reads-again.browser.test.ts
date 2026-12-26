// What could not be read while the hub was away is read again once it is back, without a press of Retry, and the note goes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { AttachmentBuilder } from 'discord.js'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'
import { pdf } from './pdf-kit.ts'

let f: Fold, message: string, channel: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  channel = f.demo.website.id
  const desk = await pairedDevice(f.hub, 'desk')
  message = (await desk.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'The notes are ready.' } })).id
  await desk.json(`/client/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT' })
}, 120_000)
afterAll(async () => { await f?.stop() })

type Place = { route: string; open: (p: Page) => Promise<{ at: Locator; there?: Locator }> }
const tab = (name: Parameters<typeof openDashboardTab>[1], route: string): Place => ({ route, open: async (p) => ({ at: await openDashboardTab(p, name) }) })
const head = (name: string) => async (p: Page) => {
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-header').getByRole('button', { name, exact: true }).click()
  return { at: p.locator('body') }
}
const places: Record<string, Place> = {
  'Manage Threads': { route: '**/client/threads/touched', open: async (p) => {
    await p.locator('.side-head').first().click()
    await p.getByRole('menuitem', { name: 'Manage Threads' }).click()
    const at = p.getByRole('dialog')
    return { at, there: at.getByRole('button', { name: 'Show' }) }
  } },
  'who reacted': { route: '**/reactions/*?*', open: async (p) => {
    const row = p.locator(`#m-${message}`)
    await row.locator('.reaction').first().waitFor()
    await row.getByText('The notes are ready.').click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reactions', exact: true }).click()
    const at = p.locator('.reactions-list')
    return { at, there: at.locator('.reactions-name').first() }
  } },
  services: tab('Services', '**/client/services'),
  numbers: tab('Stats', '**/client/machines/live'),
  logs: tab('Logs', '**/client/machines/*/log*'),
  accounts: tab('Usage', '**/client/usage/plans'),
  scheduled: { route: '**/client/schedules', open: async (p) => ({ at: await openDashboardTab(p, 'Scheduled') }) },
  Workspace: { route: '**/client/threads/*/workspace*', open: head('Workspace') },
  members: { route: '**/thread-members*', open: head('Members') },
  terminal: { route: '**/client/machines/*/terminal', open: async (p) => {
    await f.go(p, '#/x/terminal')
    return { at: p.locator('main, .chat').first() }
  } },
}
for (const [name, place] of Object.entries(places)) test.skipIf(!behaviour)(`${name}: read again once the hub is back`, async () => {
  const p = await f.page('desktop')
  try {
    let away = true
    await p.route(place.route, (r) => (away && r.request().method() === 'GET' ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fallback()))
    await f.go(p, `#/c/${channel}`)
    const { at, there } = await place.open(p)
    await at.getByRole('button', { name: 'Retry' }).waitFor()
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await at.getByRole('button', { name: 'Retry' }).waitFor()
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await there?.waitFor()
    await expect.poll(() => at.getByRole('alert').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// Back in the very moment the note is drawn: the hub by its greeting, he by the app's word. The page says it to itself as
// soon as the note is there, which is before it is painted, and nothing is let through until then.
/** `status`: how the hub refuses, 0 where the line is cut. */
type Moment = { note?: string; back: 'resumed' | 'hello'; route: string | RegExp; status?: number; open: (p: Page) => Promise<unknown> }
type Told = Window & { told?: boolean; heard?: boolean }
const withFile = (name: string, body: Buffer) => async (p: Page) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send({ content: 'Here', files: [new AttachmentBuilder(body, { name })] })
  await f.go(p, `#/c/${thread.id}${name.endsWith('.png') ? '' : `?w=${name}`}`)
}
const moments: Record<string, Moment> = {
  'Manage Threads': { ...places['Manage Threads']!, back: 'resumed' },
  'who reacted': { ...places['who reacted']!, back: 'resumed' },
  services: { ...places['services']!, back: 'resumed' },
  terminal: { ...places['terminal']!, back: 'resumed' },
  'a PDF': { back: 'resumed', route: /\/attachments\/\d+/, status: 403, open: withFile('report.pdf', pdf()) },
  'a video': { back: 'resumed', route: /\/(attachments|playable)\/\d+/, status: 0, open: withFile('clip.webm', Buffer.from('no film')) },
  'a picture': { note: '.media-cell.failed', back: 'hello', route: /\/attachments\/\d+/, status: 0, open: withFile('plan.png', Buffer.from('no picture')) },
}
// WebKit here dies when a chat with a video opens.
for (const [name, { note = '.not-loaded', back, route, status = 503, open }] of Object.entries(moments)) test.skipIf(!behaviour || (name === 'a video' && engine === 'webkit'))(`${name}: read again also when the hub is back as the note is drawn`, async () => {
  const p = await f.page('desktop')
  try {
    let states = 0, again = 0
    p.on('response', (r) => { if (r.url().endsWith('/client/state')) states++ })
    await p.addInitScript(({ note, back }) => {
      const w = window as Told, Native = window.WebSocket
      let hello = () => {}
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          this.addEventListener('message', ({ data }) => {
            if (!String(data).startsWith('{"t":"HELLO"')) return
            w.heard = true
            hello = () => this.dispatchEvent(new MessageEvent('message', { data }))
          })
        }
      }
      new MutationObserver(() => {
        if (w.told || !document.querySelector(note)) return
        w.told = true
        if (back === 'hello') hello()
        else window.dispatchEvent(new Event('vocorum:resumed'))
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    }, { note, back })
    await p.route(route, async (r) => {
      if (await p.evaluate(() => (window as Told).told)) {
        again++
        return r.fallback()
      }
      return status ? r.fulfill({ status, json: { error: 'busy' } }) : r.abort()
    })
    await f.go(p, `#/c/${channel}`)
    // What the start asks for twice would be a second read of its own.
    await expect.poll(() => states).toBeGreaterThan(1)
    expect(await p.evaluate(() => (window as Told).heard)).toBe(true)
    await open(p)
    await expect.poll(() => p.evaluate(() => (window as Told).told)).toBe(true)
    await expect.poll(() => again).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 60_000)

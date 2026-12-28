import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let target: string
let revise: () => Promise<unknown>
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (let i = 1; i <= 26; i++) {
    const post = await f.demo.website.send(`<@${f.owner}> Planting tray ${i}.`)
    if (i === 12) target = post.id
    if (i === 26) revise = () => post.edit(`<@${f.owner}> Planting tray 26. Revised.`)
  }
  await f.hub.events.flush()
}, 40_000)
afterAll(async () => { await f?.stop() })

const routes = ['Bookmarks', 'Reminders', 'Scheduled Messages', 'Notification Settings'] as const
type Destination = typeof routes[number]
const check = test.skipIf(!behaviour)

// A phone's Inbox is Discord's Notifications page: its rows, no tabs; Bookmarks and Reminders
// open from More or from its head.
async function start(destination: Destination, filtered = false, via: 'more' | 'head' = 'more') {
  const p = await f.page('phone', { theme: filtered ? 'vocorum' : 'dark' }, { ios: true })
  p.setDefaultTimeout(3000)
  // WebKit's localhost pairing in fold-kit covers HTTP, not the event
  // socket. Deliver the refresh signal there, still reading the actual hub.
  let refresh: (() => void) | undefined
  if (filtered && engine === 'webkit') await p.routeWebSocket('**/client/events*', socket => {
    // Nothing is heard on a line before its greeting.
    setTimeout(() => socket.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} })), 50)
    refresh = () => socket.send(JSON.stringify({ t: 'MENTIONS_RESTORED', d: { message_ids: [target] } }))
  })
  if (filtered) await p.route('**/client/inbox', async route => {
    const response = await route.fetch(), json = await response.json()
    const item = json.mentions[0]
    json.mentions.unshift({ ...item, message: { ...item.message, id: '1103', content: 'Role notification', mentions: [], mention_roles: ['1102'] } })
    await route.fulfill({ response, json })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const draft = p.locator('.composer textarea').first()
  await draft.fill('Keep the garden list')
  await p.locator('.chat-header .menu').first().tap()
  await p.locator('.inbox-button:visible').first().tap()
  const inbox = p.locator('.inbox-panel')
  const more = inbox.getByRole('button', { name: 'More', exact: true })
  const body = inbox.locator('.panel-body').first()
  const note = inbox.locator('.notif-open', { hasText: 'Planting tray 12.' })
  await note.waitFor()
  if (filtered) {
    await more.tap()
    await p.getByRole('menuitemcheckbox', { name: 'Show Role Mentions' }).tap()
    await inbox.getByText('Role notification', { exact: true }).waitFor({ state: 'hidden' })
    if (await p.locator('.sheet-layer').isVisible()) await p.keyboard.press('Escape')
  }
  const open = async () => {
    if (via === 'head') await inbox.locator('.panel-head').getByRole('button', { name: destination, exact: true }).tap()
    else {
      await more.tap()
      await p.locator('.sheet-layer').getByText(destination, { exact: true }).tap()
    }
    if (destination === 'Notification Settings') await p.locator('.settings-layer .settings-push.page').waitFor()
    else if (destination === 'Scheduled Messages') await p.locator('.scheduled-list').waitFor()
    else await p.getByText(`No ${destination.toLowerCase()}`, { exact: true }).waitFor()
  }
  const pos = () => note.evaluate(node => Math.round(node.getBoundingClientRect().top))
  await note.evaluate(node => node.scrollIntoView({ block: 'center' }))
  const at = await pos()
  const scroll = await body.evaluate(e => e.scrollTop)
  expect(scroll).toBeGreaterThan(200)
  const url = p.url()
  const returned = async (moved = false) => {
    await expect.poll(() => more.isVisible(), { timeout: 1200 }).toBe(true)
    expect(await pos()).toBeCloseTo(at, 0)
    const top = await body.evaluate(e => e.scrollTop)
    if (moved) expect(top).toBeGreaterThan(scroll)
    else expect(top).toBe(scroll)
    expect(p.url()).toBe(url)
    expect(await draft.inputValue()).toBe('Keep the garden list')
  }
  await open()
  return { p, inbox, more, note, returned, refresh }
}

for (const destination of routes) check(`phone More: ${destination} returns to the same notification in place`, async () => {
  const { p, returned } = await start(destination)
  try {
    if (destination === 'Notification Settings') {
      await p.locator('.settings-push.page').getByRole('button', { name: 'Back' }).tap()
      await p.locator('.settings-phone-list').waitFor()
      // The list is a drawer, with no X on a phone: it goes by Back.
      await p.goBack()
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
    } else {
      await p.locator('.panel-back:visible, .panel-close:visible').last().tap()
    }
    await returned()
  } finally { await p.context().close() }
}, 18_000)

// No For you tab on a phone to select: Bookmarks and Reminders are in the page's head as well, and
// their way back is the page's own, to the same place and to the button he went in by.
for (const destination of ['Bookmarks', 'Reminders'] as const) check(`phone head: ${destination} keeps the reading position`, async () => {
  const { p, returned } = await start(destination, false, 'head')
  try {
    await p.locator('.panel-back:visible').last().tap()
    await returned()
    await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(destination)
  } finally { await p.context().close() }
}, 15_000)

for (const destination of routes) check(`phone history: pop one level from ${destination}`, async () => {
  const { p, returned } = await start(destination)
  try {
    const pop = () => p.evaluate(() => history.back())
    if (destination === 'Notification Settings') {
      await pop()
      await p.locator('.settings-push.list:not([data-away]) .settings-phone-list').waitFor()
    }
    await pop()
    await p.locator('.settings-layer, .scheduled-list').waitFor({ state: 'hidden' })
    await returned()
  } finally { await p.context().close() }
}, 15_000)

check('a new notification while away keeps the filtered anchor and dismisses only the original message', async () => {
  const { p, more, note, inbox, returned, refresh } = await start('Bookmarks', true)
  try {
    await f.demo.website.send(`<@${f.owner}> New planting plan`)
    // The mounted list re-reads on a change to one of its existing rows.
    const fresh = p.waitForResponse('**/client/inbox', { timeout: 3000 })
    await revise()
    await f.hub.events.flush()
    refresh?.()
    await fresh
    await p.keyboard.press('Escape')
    await inbox.locator('.notif-open', { hasText: 'New planting plan' }).waitFor()
    await returned(true)
    // The new-message notice can still cover the header. Keyboard activation
    // also verifies that focus can reach the restored action.
    await more.press('Enter')
    expect(await p.getByRole('menuitemcheckbox', { name: 'Show Role Mentions' }).getAttribute('aria-checked')).toBe('false')
    await p.keyboard.press('Escape')
    await returned(true)
    expect(await inbox.getByText('Role notification', { exact: true }).count()).toBe(0)
    // A row has nothing on it to press: a hold has Remove Notification.
    const b = (await note.boundingBox())!
    if (engine === 'chromium') {
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 20 }] })
      await p.waitForTimeout(700)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else await note.dispatchEvent('contextmenu')
    const request = p.waitForRequest('**/client/mentions/dismiss', { timeout: 3000 })
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove Notification' }).tap()
    expect((await request).postDataJSON().message_ids).toEqual([target])
    await note.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 15_000)

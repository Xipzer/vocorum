// What a press makes in a page (a code in the place of its button, a form, a value) is seen whole: the page goes there in one move, by the
// clock of what grows round it, and nowhere where it is in view already (useSeenWhole, scroll-anchor.ts). A link to connect and a
// computer's code: connect-screens, add-computer.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { Locator, Page, Route } from 'playwright-core'
import { backToList, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'
import { madeWhole, watchMade, wayBack } from './holds-kit.ts'

const check = test.skipIf(!ready), DAY = 86_400_000
const LINK = `http://203.0.113.7:47080/?code=ABCDEFGHJK&h=hub.example.com&p=47443&fp=${'ab'.repeat(32)}`, HUB = { name: 'hub.example.com', short: 'desk' }
let f: Fold | undefined
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  // Members who have no device yet, enough of them that their page is long.
  const mine = await pairedDevice(f.hub, 'a computer')
  for (const username of ['ada', 'ben', 'cleo', 'dora', 'emil', 'fay', 'gus', 'hana']) await mine.json(`/client/guilds/${f.demo.website.guildId}/invites`, { method: 'POST', json: { username } })
}, 120_000)
afterAll(async () => { await f?.stop() })

const SCREENS = {
  'a computer': [{ width: 1440, height: 900 }, {}],
  'a tall window': [{ width: 1440, height: 1200 }, {}],
  'a low window': [{ width: 1200, height: 560 }, {}],
  'a very low window': [{ width: 1200, height: 420 }, {}],
  'an iPad': [{ width: 834, height: 1194 }, { touch: true, ios: true }],
  'a small phone': [{ width: 375, height: 667 }, { touch: true, ios: true }],
  'a phone on its side': [{ width: 844, height: 390 }, { touch: true, ios: true }],
} as const
type Screen = keyof typeof SCREENS
const isPhone = (on: Screen) => on.includes('phone')
const pages: Page[] = []
afterEach(async () => { for (const p of pages.splice(0)) await p.context().close() })

/** `few`: his own devices alone, on a page with room under them. `answers`: before the code for a device is given. */
async function opened(on: Screen, { still = false, few = false, answers = async () => {} } = {}) {
  const [size, more] = SCREENS[on], p = await f!.page(size, {}, { ...more, motion: still ? 'reduced' : true }), now = Date.now()
  pages.push(p)
  const gives = (json: object) => (r: Route) => r.fulfill({ json })
  const made = { id: 'a', places: 1, taken: [], open: true }, invite = { ...made, until: now + DAY, code: 'ABCDEFGHJK', expires_at: now + DAY, ways: { link: LINK, hub: HUB } }
  await p.route('**/client/setup/reach', gives({ state: 'open', network: 'tailscale', again: false, failed: null, browser: null }))
  await p.route('**/client/devices/pair', async (r) => { await answers(); await gives({ ...made, until: now + 600_000, code: 'ABCDEF', expires_at: now + 600_000, qr: LINK, hub: HUB, app_link: null })(r) })
  await p.route('**/client/codes/*', gives({ ...made, until: now + 600_000 }))
  await p.route('**/client/devices', async (r) => {
    const response = await r.fetch(), { devices } = await response.json() as { devices: object[] }
    await r.fulfill({ response, json: { devices: [...devices, ...(few ? [] : ['Studio', 'Attic', 'Kitchen', 'Porch', 'Shed', 'Loft'].map((name) => ({ id: name, name, created_at: now - 9 * DAY, last_seen_at: now, current: false, online: true, push: true, kind: 'browser' })))] } })
  })
  await p.route('**/client/secrets', gives({ secrets: ['TIDE', 'HARBOUR', 'LANTERN', 'ANCHOR', 'COMPASS', 'SEXTANT', 'RUDDER', 'KEEL', 'MAST', 'SAIL', 'BUOY', 'PIER'].map((name) => ({ name: `${name}_KEY`, machines: [], created_at: now - 9 * DAY, last_used: null })) }))
  // What asks him first for an invite: with his yes in the app its code comes in the card.
  let yes = false
  await p.route('**/client/requests', (r) => gives({ requests: Array.from({ length: 9 }, (_, i) => ({
    id: `00000000000${i}`, kind: 'invite', origin: 'an agent', reason: 'Helps with the docs', summary: `Invite a new person, ${'abcdefghi'[i]}lex`, route: `/client/guilds/${f!.demo.website.guildId}/invites`,
    created_at: now, expires_at: now + DAY, ...(yes && i === 8 ? { status: 'approved', decided_at: now, result: { ...invite, user: { username: 'ilex' }, pairing: 'ready' } } : { status: 'pending' }),
  })) })(r))
  await p.route('**/client/his-yes', (r) => { yes = true; return gives({})(r) })
  await p.route('**/client/guilds/*/invites', (r) => gives(r.request().method() === 'GET' ? [] : invite)(r))
  await p.route('**/client/users/*/welcome', gives(invite))
  await f!.go(p, `#/c/${f!.demo.website.id}`)
  return p
}
const layer = (p: Page) => p.locator('.settings-layer'), button = (p: Page, name: string) => layer(p).getByRole('button', { name, exact: true }).last()
const settings = async (p: Page, page: string) => {
  await p.keyboard.press('Control+,')
  await layer(p).locator('.settings-nav-item', { hasText: page }).first().click()
}
const members = async (p: Page, on: Screen) => {
  if (isPhone(on)) {
    await backToList(p)
    await p.locator('.thread-search-tools').getByRole('button', { name: 'Invite people' }).tap()
    await button(p, 'Back').click()
    await p.locator('.settings-behind > .behind').waitFor({ state: 'detached' })
  } else {
    await p.locator('.side-title').first().click()
    await p.getByRole('menuitem', { name: /Server Settings/ }).click()
    await layer(p).locator('.settings-nav-item', { hasText: /^Members$/ }).first().click()
  }
  await layer(p).getByText('hana').first().waitFor()
}
const atRest = async (at: Locator) => {
  await at.waitFor()
  for (let was = -1, y = 0; y !== was; y = (await at.boundingBox())!.y) { was = y; await at.page().waitForTimeout(400) }
}
/** `at` stands at the foot of what he sees of its page, as far as that goes. */
const atFoot = async (at: Locator, under = 24) => {
  await atRest(at)
  const view = await at.evaluateHandle((el) => {
    let view = el as HTMLElement
    while (view.parentElement && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement
    return view
  })
  await at.evaluate((el, [view, under]) => { view.scrollTop += el.getBoundingClientRect().bottom + under - view.getBoundingClientRect().top - view.clientHeight }, [view, under] as const)
  await atRest(at)
  return view
}
type Case = { screens: readonly Screen[]; /** Gives what is pressed. */ open: (p: Page, on: Screen) => Promise<Locator>; first: string; last: string; over: string; grows?: string }
const DEVICE: Case = {
  screens: ['a computer', 'a low window', 'an iPad'], first: '.settings-group:has(.oneoff-code) > .settings-heading', last: '.settings-unfolds', over: '.settings-group:has(.oneoff) > .settings-heading', grows: '.settings-group:has(.oneoff)',
  open: async (p) => { await settings(p, 'Devices'); return button(p, 'Make a code') },
}
const CASES: Record<string, Case> = {
  'a code for a device': DEVICE,
  'a code for a member': {
    screens: ['a computer', 'an iPad', 'a small phone'], first: '.settings-code', last: '.settings-code', over: '[data-his]',
    open: async (p, on) => {
      await members(p, on)
      if (isPhone(on)) await layer(p).locator('.settings-item', { hasText: 'hana' }).click()
      const press = button(p, 'Welcome')
      await press.evaluate((el) => { (el.closest('.settings-member')?.firstElementChild as HTMLElement | null ?? el).dataset['his'] = '' })
      return press
    },
  },
  'the form to invite': {
    screens: ['a very low window'], first: '.settings-create', last: '.settings-create', over: '.settings-title',
    open: async (p, on) => { await members(p, on); return button(p, 'Invite a person') },
  },
  'a code in the place of that form': {
    screens: ['a low window'], first: '.settings-code', last: '.settings-code', over: '.settings-title',
    open: async (p, on) => {
      await members(p, on)
      await button(p, 'Invite a person').click()
      await button(p, 'One more').click()
      return button(p, 'Create Invite')
    },
  },
  'the code of an invite he approves': {
    screens: ['an iPad'], first: '.settings-code', last: '.settings-code', over: '.request-summary',
    open: async (p) => {
      await p.evaluate(() => {
        const bridge = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__, invoke = bridge.invoke
        bridge.invoke = async (cmd, args) => { if (cmd === 'approve_request') await fetch('/client/his-yes'); else return invoke(cmd, args) }
      })
      await f!.go(p, '#/requests/000000000008')
      return p.locator('.request-card').last().getByRole('button', { name: 'Approve', exact: true })
    },
  },
  'the form for a secret': {
    screens: ['a computer', 'a low window'], first: '.settings-secret:has(.settings-secret-edit)', last: '.settings-secret .settings-secret-edit > .settings-actions', over: '.settings-secret:last-child .settings-label', grows: '.settings-group:has(.settings-secret)',
    open: async (p) => { await settings(p, 'Secrets'); return button(p, 'Change') },
  },
}
const say = async (p: Page, name: string, went: Awaited<ReturnType<typeof madeWhole>>) => {
  const out = process.env['MADE_OUT']
  if (!out) return
  console.log(`MADE ${name} ${JSON.stringify({ room: went.room, by: went.by, back: [wayBack(went.over), wayBack(went.foot)], over: went.over.filter((y, i) => y !== went.over[i - 1]) })}`)
  await p.screenshot({ path: `${out}/${name.replace(/[ ,:()]+/g, '-')}.png` })
}
for (const [what, { screens, open, ...parts }] of Object.entries(CASES)) for (const on of screens) check(`${what} is seen whole after one move (${on})`, async () => {
  const p = await opened(on), press = await open(p, on)
  // (The form to invite is at the top of its page.)
  await (what.includes('form to') ? atRest : atFoot)(press)
  await watchMade(p, parts)
  await press.click()
  const went = await madeWhole(p)
  await say(p, `${what} (${on})`, went)
  // Of one that is taller than the view the top is seen.
  if (went.room.under < 23.5) expect(went.room.over).toBeCloseTo(16, 0)
  else expect(went.room.under, 'so far over the edge').toBeLessThanOrEqual(25)
  expect(went.by, 'so far the page went').toBeGreaterThan(20)
  expect(new Set(went.over).size, 'where it began, where it ends, and on the way').toBeGreaterThan(2)
  expect(Math.max(wayBack(went.over), wayBack(went.foot)), 'so far anything went the other way').toBeLessThanOrEqual(1)
}, 60_000)

check('what is in view already moves nothing, nor does one that is taller than the view and begins at its top', async () => {
  const p = await opened('a tall window', { few: true }), press = await DEVICE.open(p, 'a tall window')
  await atRest(press)
  await watchMade(p, DEVICE)
  await press.click()
  const went = await madeWhole(p)
  await say(p, 'whole already', went)
  expect(went.room.under).toBeGreaterThanOrEqual(0)
  expect([went.by, new Set(went.over).size]).toEqual([0, 1])
  // Its own page on a phone, where the code comes in the place of the same button.
  const on = await opened('a phone on its side')
  await on.evaluate(() => { location.hash = '#/settings/add-device' })
  await on.getByRole('img', { name: 'Pairing QR code' }).waitFor()
  await button(on, 'End code').click()
  await atRest(button(on, 'Make a code'))
  await watchMade(on, { ...DEVICE, first: '.oneoff', over: '.settings-phone-head' })
  await button(on, 'Make a code').click()
  const beside = await madeWhole(on)
  await say(on, 'on its side', beside)
  expect(beside.room.under).toBeLessThan(0)
  expect(beside.by).toBe(0)
}, 60_000)

check('with motion reduced it is whole in the first picture that has it', async () => {
  const p = await opened('a computer', { still: true }), press = await DEVICE.open(p, 'a computer')
  await atFoot(press)
  await watchMade(p, DEVICE)
  await press.click()
  const { over, room } = await madeWhole(p)
  expect(room.under).toBeCloseTo(24, 0)
  expect(over.filter((y, i) => y !== over[i - 1]), 'before the code, and with it').toHaveLength(2)
}, 60_000)

// His own press or scroll, as the page has just set out: made in it, where no busy computer is late with them.
check.each(['pointerdown', 'wheel'] as const)('the page stops where it is as he goes on by himself (%s)', async (what) => {
  const p = await opened('a computer'), press = await DEVICE.open(p, 'a computer')
  const view = await atFoot(press)
  const at = await view.evaluate((view, what) => {
    const from = view.scrollTop, w = window as unknown as { left?: number }, { play } = Animation.prototype
    // Slowly: on a busy computer it is there with its second picture.
    Animation.prototype.play = function () { this.playbackRate = 0.02; play.call(this) }
    view.addEventListener('scroll', () => {
      if (w.left !== undefined || view.scrollTop === from) return
      view.dispatchEvent(what === 'wheel' ? new WheelEvent('wheel', { bubbles: true }) : new PointerEvent('pointerdown', { bubbles: true }))
      w.left = view.scrollTop
    })
    return from
  }, what)
  await press.click()
  await p.waitForFunction(() => (window as unknown as { left?: number }).left !== undefined)
  await p.waitForTimeout(3000)
  const [left, now] = await view.evaluate((view) => [(window as unknown as { left: number }).left, view.scrollTop])
  expect(left).toBeGreaterThan(at)
  expect(left).toBeLessThan(at + 250)
  expect(now).toBe(left)
}, 60_000)

check('a page that he has his finger on as the code comes is not taken from him', async () => {
  let comes = () => {}
  const p = await opened('an iPad', { answers: () => new Promise<void>((done) => { comes = done }) }), press = await DEVICE.open(p, 'an iPad')
  const view = await atFoot(press)
  await press.tap()
  const from = await view.evaluate((view) => {
    const finger = new Touch({ identifier: 1, target: view, clientX: 400, clientY: 400 })
    view.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [finger], targetTouches: [finger], changedTouches: [finger] }))
    return view.scrollTop
  })
  comes()
  await p.getByRole('img', { name: 'Pairing QR code' }).waitFor()
  await p.waitForTimeout(700)
  expect(await view.evaluate((view) => view.scrollTop)).toBe(from)
}, 60_000)

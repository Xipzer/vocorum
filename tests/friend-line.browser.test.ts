// A friend's agent on Trusted (docs/connect.md): what it and his own agents say to each other is one line, the same as between
// his own (relayed.browser.test.ts), with a mark and a colour of its own; what was held of it is a card. FOLD_ENGINE=webkit:
// the iPhone's engine. FOLD_SHOTS=after takes pictures.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { weakInk } from './contrast-kit.ts'
import { holdRow } from './hold-kit.ts'
import { side, type Side } from './connect-kit.ts'
import { waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders()
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>, robin: Side, friend = '', chat = ''
let shop: { id: string }, garden: { id: string }
const at: Record<string, string> = {}
const JOBS: Record<string, object> = {
  answered: { id: 'a1', name: 'shop', side: 'gives', line: true, state: 'ended', question: true, what: 'Where is a price rounded, and is it tested?', answer: 'In cart.ts, line by line. There is a test for it.', why: null },
  changed: { id: 'a2', name: 'shop', side: 'gives', line: true, state: 'ended', what: 'Round the sum once and not each line', files: 4, back: true, why: null },
  asks: { id: 'a3', name: 'bakery', side: 'asks', line: true, state: 'ended', question: true, what: 'How do you round a price?', answer: 'Up from five, once for the whole sum.', why: null },
  stopped: { id: 'a7', name: 'shop', side: 'gives', line: true, state: 'ended', what: 'Print every price', why: 'You stopped it' },
  waits: { id: 'a6', name: 'bakery', side: 'asks', line: true, state: 'asked', question: true, what: 'Which flour do you use?', answer: null, why: null },
  works: { id: 'a4', name: 'shop', side: 'gives', line: true, state: 'open', what: 'Check that the shop still builds', why: null },
}
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  f = await startFold()
  f.hub.options.config.connect = { relays: [relay.url] }
  f.hub.friends.program = async () => folders.dir
  await f.hub.friends.start()
  await f.hub.twin.prisma.user.update({ where: { id: f.owner }, data: { globalName: 'Alex' } })
  robin = await side('Robin', relay.url, folders.dir)
  const { link } = await robin.device.json('/client/friends/link', { method: 'POST', json: {} })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  const made = await p.evaluate(async (link) => (await fetch('/client/friends', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) })).json(), link)
  await p.context().close()
  friend = made.user_id; chat = made.channel_id
  await robin.say('My agent helps with the shop today, yours may ask it too')
  await waitFor(async () => (await f.hub.twin.prisma.message.count({ where: { channelId: chat } })) === 1)

  garden = await f.demo.website.threads.create({ name: 'Garden pages' })
  shop = await f.demo.website.threads.create({ name: 'Checkout page' })
  for (const name of ['asks', 'waits']) JOBS[name] = { ...JOBS[name], thread: shop.id }
  const bot = f.hub.options.config.botUserId, say = (channelId: string, userId: string, content: string, extra?: Record<string, unknown>) => f.hub.twin.simulateUserMessage({ channelId, userId, content, ...(extra && { extra }) })
  for (const [name, job] of Object.entries(JOBS)) at[name] = (await say(chat, friend, 'Robin’s agent', { friend_job: job })).id
  await say(shop.id, f.owner, 'How do we round the prices in the checkout?')
  await say(shop.id, bot, 'I look at how the garden pages and Robin’s shop do it.')
  at['own'] = (await say(shop.id, bot, 'We round each line, up from five.', { writer: { machine: 'studio', thread: garden.id } })).id
  at['theirs'] = (await say(shop.id, bot, 'Up from five, once for the whole sum. A sum of rounded lines can be a cent off.', { writer: { machine: 'studio' } })).id
  at['last'] = (await say(shop.id, bot, 'I round once, for the whole sum, as Robin’s shop does. Both pages show the same price now.')).id
}, 120_000)
afterAll(async () => { await f?.stop(); await robin?.t.cleanup(); await relay?.stop(); folders.clean() })

/** What the hub is still to say of it: whose answer it was, the linked chat, and the jobs of this friend. */
async function open(size: Size, to: string, keep: Record<string, string> = { theme: 'dark' }) {
  const p = await f.page(size, keep, { touch: size === 'phone', ...(size === 'phone' && { scale: 2 }) })
  await p.route((url) => /^\/client\/channels\/\d+\/messages/.test(url.pathname), async (r) => {
    const response = await r.fetch(), body = await response.text()
    if (!body.includes(at['theirs']!)) return r.fulfill({ response, body })
    const json = JSON.parse(body), list = Array.isArray(json) ? json : json.messages
    for (const m of list) if (m.id === at['theirs']) m.author.writer = { machine: 'studio', friend: { id: friend, name: 'Robin', job: 'a3' } }
    await r.fulfill({ response, json })
  })
  await p.route((url) => url.pathname === '/client/friends', async (r) => {
    const response = await r.fetch(), json = await response.json()
    await r.fulfill({ response, json: { friends: json.friends.map((x: object) => ({ ...x, work: { level: 'trusted', folders: [], jobs: Object.entries(JOBS).map(([name, j]) => ({ asked: 1, opened: 2, ended: 3, ends: null, commands: 3, taken: 3, back: false, message: at[name], ...j })) } })) } })
  })
  await p.route((url) => url.pathname === `/client/channels/${shop.id}/links`, async (r) => {
    const response = await r.fetch(), now = new Date().toISOString(), one = { count: 1, last: now, messageId: at['theirs'], messageChannelId: shop.id }
    await r.fulfill({ response, json: { links: [{ id: garden.id, kind: 'liaison', ...one }, { id: chat, kind: 'friend', name: 'Robin’s agent', ...one }] } })
  })
  await f.go(p, `#/c/${to}`)
  return p
}
const row = (p: Page, name: string) => p.locator(`#m-${at[name]}`)
const line = (p: Page, name: string) => row(p, name).locator('.message-body > .steps')
const chip = (p: Page, name: string) => line(p, name).locator('.mention')
const words = async (l: Locator) => (await l.innerText()).replace(/\s+/g, ' ').trim()
const drawn = (l: Locator) => l.evaluate((e) => ({ ink: getComputedStyle(e).color, mark: e.querySelector('path')!.getAttribute('d') }))

test.skipIf(!ready).each(['phone', 'desktop'] as const)('on a %s: in his agent’s thread and in the chat with the friend', async (size) => {
  const phone = size === 'phone', p = await open(size, shop.id), press = (l: Locator) => (phone ? l.tap() : l.click())
  const shot = async (what: string) => { await atRest(p); await still(p, `${size}-friend-line-${what}`) }
  try {
    await line(p, 'theirs').waitFor()
    // The same line twice, one of his own and one of the friend's: told apart by the mark and by the colour.
    expect(await words(line(p, 'own'))).toBe('Garden pages We round each line, up from five.')
    expect(await words(chip(p, 'theirs'))).toBe('Robin’s agent')
    const [own, theirs] = [await drawn(chip(p, 'own')), await drawn(chip(p, 'theirs'))]
    expect(theirs.ink).not.toBe(own.ink); expect(theirs.mark).not.toBe(own.mark)
    const [a, b] = [(await line(p, 'own').boundingBox())!, (await line(p, 'theirs').boundingBox())!]
    expect(b.height).toBe(a.height); expect(b.x).toBe(a.x)
    if (!phone) {
      // Under the thread in the list, beside the linked thread of his own.
      await p.getByRole('button', { name: '2 linked sessions' }).click()
      const linked = p.locator('.linked-row')
      await expect.poll(async () => Promise.all((await linked.all()).map(words))).toEqual(['Garden pages liaison', 'Robin’s agent friend'])
      expect(await linked.nth(1).getAttribute('data-opens')).toBe(chat)
    }
    await shot('thread')
    // Held, or pressed with the other button, its name has the menu of his own agent's name, not the message's.
    const menu = async (name: string) => {
      await (phone ? holdRow(chip(p, name)) : chip(p, name).click({ button: 'right' }))
      await p.locator('.sheet').getByText('Copy link').waitFor()
      const all = await p.locator('.sheet').locator('.sheet-item, .menu-item').allInnerTexts()
      await p.keyboard.press('Escape'); await p.locator('.sheet').waitFor({ state: 'detached' })
      return all
    }
    expect(await menu('theirs')).toEqual(await menu('own'))
    // Its name leads to where it stands in the chat with him.
    await press(chip(p, 'theirs'))
    await row(p, 'asks').waitFor()
    expect(new URL(p.url()).hash).toContain(chat)

    // No card and no button, until a line is opened.
    expect(await row(p, 'answered').locator('..').locator('.approval').count()).toBe(0)
    expect(await words(line(p, 'answered'))).toBe('Robin’s agent In cart.ts, line by line. There is a test for it.')
    expect(await words(line(p, 'changed'))).toBe('Robin’s agent Changed 4 files')
    // Of his own that asked: that thread's own name and colour, and the way to it.
    // The one he came to stands open, as every line a link leads to.
    await row(p, 'asks').getByText('How do you round a price?').waitFor()
    await line(p, 'asks').getByRole('button').click({ position: { x: 6, y: 8 } })
    await expect.poll(() => words(line(p, 'asks'))).toBe('Checkout page Up from five, once for the whole sum.')
    expect((await drawn(chip(p, 'asks'))).ink).toBe(own.ink)
    expect(await words(line(p, 'works'))).toBe('Robin’s agent Check that the shop still builds')
    await line(p, 'works').getByRole('img', { name: 'At work' }).waitFor()
    // One that has no yes yet is not at work, and one that was stopped says so.
    await line(p, 'waits').getByRole('img', { name: 'Waits for Robin.' }).waitFor()
    expect(await line(p, 'waits').getByRole('img', { name: 'At work' }).count()).toBe(0)
    expect(await words(line(p, 'stopped'))).toBe('Robin’s agent You stopped it: Print every price')
    await shot('chat')
    await press(line(p, 'changed').getByRole('button'))
    await row(p, 'changed').getByText('Round the sum once and not each line').waitFor()
    await row(p, 'changed').getByText('Changed 4 files in shop').waitFor()
    await row(p, 'changed').getByRole('button', { name: 'Put back' }).waitFor()
    await shot('opened')
    await press(chip(p, 'asks'))
    await line(p, 'own').waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('what was held of it is a card, with why, and asks for him', async () => {
  const held = { ...JOBS['changed'], id: 'a5', held: '1 file waits: it starts something by itself', state: 'ended', taken: null }
  JOBS['held'] = held
  at['held'] = (await f.hub.twin.simulateUserMessage({ channelId: chat, userId: friend, content: 'Robin’s agent', extra: { friend_job: held } })).id
  const p = await open('phone', chat)
  await p.route((url) => /\/work\/jobs\/a5\/changes$/.test(url.pathname), (r) => r.fulfill({ json: { changes: [{ file: 'package.json', how: 'changed', added: 3, size: 1, program: false, care: true, hidden: false, yours: false }] } }))
  try {
    await row(p, 'held').locator('.approval').getByText('1 file waits: it starts something by itself').waitFor()
    expect(await line(p, 'held').count()).toBe(0)
    expect(await row(p, 'held').locator('.approval').getAttribute('data-edge')).toBe('waiting')
    await row(p, 'held').getByRole('button', { name: 'Look' }).waitFor()
    await atRest(p); await still(p, 'phone-friend-line-held')
  } finally { delete JOBS['held']; await p.context().close() }
}, 60_000)

test.skipIf(!ready)('its name reads in every theme, and is never the colour of his own', async () => {
  for (const keep of [{ theme: 'dark' }, { theme: 'light' }, { theme: 'ash' }, { theme: 'onyx' }, { theme: 'vocorum' }, { theme: 'dark', accentColour: 'pink' }, { theme: 'ash', accentColour: '#e6409a' }, { theme: 'light', accentColour: '#e6409a' }, { theme: 'dark', accentColour: 'violet' }, { theme: 'dark', themeGradient: 'sunset' }, { theme: 'light', themeGradient: 'mint-apple' }] as Array<Record<string, string>>) {
    const p = await open('phone', shop.id, keep), of = JSON.stringify(keep)
    try {
      await chip(p, 'theirs').waitFor(); await atRest(p)
      expect((await weakInk(p, { meant: [] })).filter((w) => w.what.includes('Robin’s agent')), of).toEqual([])
      // Told apart by the colour as well: far enough from each other in what the eye sees (OKLab).
      const apart = await p.evaluate(([a, b]) => {
        const lab = (id: string) => { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!; c.fillStyle = getComputedStyle(document.querySelector(`#m-${id} .steps .mention`)!).color; c.fillRect(0, 0, 1, 1)
          const [r, g, bl] = [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
          const [l, m, s] = [0.4122 * r + 0.5363 * g + 0.0515 * bl, 0.2119 * r + 0.6807 * g + 0.1074 * bl, 0.0883 * r + 0.2817 * g + 0.63 * bl].map(Math.cbrt) as [number, number, number]
          return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s] }
        const [x, y] = [lab(a!), lab(b!)]
        return Math.hypot(...x.map((v, i) => v - y[i]!))
      }, [at['own'], at['theirs']])
      expect(apart, of).toBeGreaterThan(0.07)
      await still(p, `phone-friend-line-${Object.values(keep).join('-').replace('#', '')}`)
    } finally { await p.context().close() }
  }
}, 180_000)

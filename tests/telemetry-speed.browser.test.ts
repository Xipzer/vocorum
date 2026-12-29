// Speed on the Usage page (web/src/usage/speed.tsx): a word for each wait, its times, and what is not known yet.
// FOLD_SHOTS takes the page in three themes and three widths.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { SpeedReply } from '../src/telemetry-timeline-types.ts'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { hued, inked } from './scale-page-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const REPLY: SpeedReply = {
  days: 7,
  devices: [
    { name: 'Pocket phone', wrong: 12, counts: { older: 28, retried: 1 }, rows: [
      { id: 'open-here', n: 412, mid: 64, tenth: 118 }, { id: 'open-kept', n: 88, mid: 96, tenth: 340 }, { id: 'open-hub', n: 12 }, { id: 'start-kept', n: 61, mid: 820, tenth: 1640 },
      { id: 'list', n: 2703, mid: 44, tenth: 61, was: 72 }, { id: 'touch', n: 18416, mid: 10, tenth: 15 }, { id: 'keyboard', n: 823, mid: 22, tenth: 35 }, { id: 'sheet', n: 331, mid: 53, tenth: 218, was: 55 }, { id: 'mic', n: 32, mid: 733, tenth: 1144 }] },
    { name: 'Desk computer in the upstairs room', wrong: 0, counts: {}, rows: [{ id: 'open-hub', n: 40, mid: 380, tenth: 900 }, { id: 'wheel', n: 4065, mid: 12, tenth: 13 }] },
    { name: 'Kitchen tablet', wrong: 0, counts: {}, rows: [{ id: 'drawer', n: 3 }] },
  ],
}
async function open(size: Size, touch: boolean, reply: SpeedReply | null, theme?: string) {
  const p = await f.page(size, theme ? { theme } : {}, { ios: touch, touch })
  let now = reply
  await p.route('**/client/telemetry/timeline/speed', (r) => (now ? r.fulfill({ json: now }) : r.fulfill({ status: 500, json: { error: 'no' } })))
  await f.go(p, '#/x/usage')
  const tab = p.locator('.usage').getByRole('tab', { name: 'Speed' })
  await (touch ? tab.tap() : tab.click())
  return { p, answer: (to: SpeedReply) => { now = to } }
}

for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: each device has its waits, in a word and in numbers`, async () => {
  const { p } = await open(size, touch, REPLY)
  try {
    const phone = p.getByRole('region', { name: 'Pocket phone' }), row = (what: string) => phone.locator('li', { hasText: what })
    await phone.waitFor()
    // How fast it is says nothing bad: a word is white, and grey where it is slow or not known.
    const white = '--text', grey = '--text-muted'
    expect(await inked(phone.locator('.sp-word'))).toEqual([['Quick', white], ['Sometimes slow', grey], ['Too few to say', grey], ['Quick', white], ['Quick', white], ['Quick', white], ['Fine', white], ['Sometimes slow', grey], ['Slow', grey]])
    expect(await hued(p.locator('.sp'))).toEqual([])
    expect(await row('follows the finger').locator('.sp-time').innerText()).toBe('usually 44 ms, one in ten over 61 ms, 72 ms before that · the last 2,703 times')
    expect(await row('menu from below').locator('.sp-time').innerText()).not.toContain('before that')
    expect(await row('Starting to record').locator('.sp-time').innerText()).toContain('over 1.1 s')
    expect(await phone.locator('.us-note').innerText()).toBe('Felt wrong 12 times, 28 waits for older messages, 1 load that needed several tries.')
    expect(await p.getByRole('region', { name: 'Desk computer' }).locator('.sp-word').allTextContents()).toEqual(['Quick', 'No numbers yet', 'Quick'])
    expect(await p.getByRole('region', { name: 'Desk computer' }).locator('.sp-what').allTextContents()).toEqual(['Opening a chat from the hub', 'Starting the app', 'A list follows the wheel'])
    expect(await p.locator('.sp').innerText()).toContain('Hardly used, so too few to say: Kitchen tablet.')
    expect(await p.locator('.usage .messages').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    // The four views stand on one line.
    expect(new Set(await p.locator('.us-views [role=tab]').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top)))).size).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('not to be read: Retry; nothing recorded is said, and is no speed; with recording off, that is why', async () => {
  await f.hub.telemetry.set(true)
  const { p, answer } = await open('desktop', false, null)
  try {
    await p.locator('.sp').getByRole('alert').waitFor()
    answer({ days: 7, devices: [] })
    await p.locator('.sp').getByRole('button', { name: 'Retry' }).click()
    await p.getByText('Nothing recorded', { exact: true }).waitFor()
    expect(await p.locator('.sp-word').count()).toBe(0)
    await f.hub.telemetry.set(false)
    await p.getByText('Recording is off.').waitFor()
    expect((await p.locator('.sp').innerText()).trim()).toBe('Recording is off. Open Settings')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  for (const [name, size, touch, theme] of [['desktop', 'desktop', false], ['phone', 'phone', true], ['narrow', { width: 320, height: 640 }, true], ['phone-light', 'phone', true, 'light'], ['desktop-vocorum', 'desktop', false, 'vocorum']] as Array<[string, Size, boolean, string?]>) {
    const { p } = await open(size, touch, REPLY, theme)
    await p.locator('.sp-rows').first().waitFor()
    await still(p, `speed-${name}`)
    await p.context().close()
  }
}, 120_000)

// Every "Show me" of Help, gone on the real app as a person goes it (help-walk-kit.ts): on a computer, an iPhone and an iPad, and in WebKit too
// with FOLD_ENGINE=webkit. A step that names a control nobody finds, or a page that names one that is nowhere on the way, is red here.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { pieces, stepsOf, TOPICS } from '../src/help/topics.ts'
import { engine, ready } from './fold-kit.ts'
import { goThrough, type Gone } from './help-walk-kit.ts'
import { SCREENS, startHelpWindows, type Screen } from './help-window.ts'
import { inTurn } from './helpers.ts'

let on: Awaited<ReturnType<typeof startHelpWindows>>
beforeAll(async () => { if (ready) on = await startHelpWindows(engine) }, 120_000)
afterAll(async () => { await on?.stop() })

/** The way of one topic; null where it has none, or this hub does not have it. */
async function way(device: Screen, t: (typeof TOPICS)[number]): Promise<Gone | null> {
  const p = await on.open(device), touch = device !== 'computer'
  try {
    await on.topic(p, t.id)
    if (!await p.locator('.help-show').count()) return null
    return await goThrough(p, t.id, { touch, names: stepsOf(t, touch ? 'touch' : 'computer').flatMap(pieces).flatMap((x) => ('name' in x ? [x.name] : [])) })
  } catch (e) {
    return { id: t.id, wrong: [`threw ${(e as Error).message.slice(0, 200)}`], trail: [] }
  } finally { await p.context().close() }
}
// These write into the same thread, or make something: one after the other.
const ALONE = ['queue', 'add', 'fork', 'first-job', 'project']
// What the made-up hub has not (a bot of Discord's, the app on this device), or what is no way on that device.
const NOT_HERE = ['lock', 'docked', 'both']

test.skipIf(!ready).each(SCREENS)('every "Show me" arrives, and every control it names is there: %s', async (device) => {
  const gone: Gone[] = [], none: string[] = [], topics = inTurn(TOPICS, 12)
  const go = async (t: (typeof TOPICS)[number]) => {
    let one = await way(device, t)
    // A loaded machine draws late: what is truly gone is gone twice.
    if (one?.wrong.length) one = await way(device, t)
    if (one) gone.push(one)
    else none.push(t.id)
    if (ALONE.includes(t.id)) await on.hub.clearQueue()
  }
  const calm = topics.filter((t) => !ALONE.includes(t.id))
  await Promise.all([0, 1, 2, 3].map(async () => { for (let t; (t = calm.shift());) await go(t) }))
  for (const t of topics.filter((one) => ALONE.includes(one.id))) await go(t)
  expect(gone.filter((g) => g.wrong.length).map((g) => `${g.id}: ${g.wrong.join(' | ')}\n    after ${g.trail.join(' > ')}`)).toEqual([])
  const NO_WAY = ['voice-point', 'voice-note', 'jobs', 'ask', 'briefing', 'leave', 'talk-away', 'speed', 'on-this-computer', 'friend-agents', ...NOT_HERE, device === 'computer' ? 'hold' : 'keys']
  expect(none.sort()).toEqual(NO_WAY.filter((id) => topics.some((t) => t.id === id)).sort())
}, 600_000)

test.skipIf(!ready)('the words lie on no row of the menu that a row opens beside it', async () => {
  const p = await on.open('computer', { size: { width: 1120, height: 700 } })
  await on.topic(p, 'model')
  await p.locator('.help-show').click()
  await p.locator('.walk-card').getByText('Right-click').waitFor()
  await p.locator('.sidebar').getByText('Speed up the test suite').first().click({ button: 'right' })
  await p.getByRole('menuitem', { name: /^Model/ }).first().hover()
  await p.locator('.sheet-fly .sheet-item').first().waitFor()
  const apart = async () => {
    const [words, menu] = await Promise.all([p.locator('.walk-card').boundingBox(), p.locator('.sheet-fly').boundingBox()])
    return Boolean(words && menu && (words.x >= menu.x + menu.width || words.x + words.width <= menu.x || words.y >= menu.y + menu.height || words.y + words.height <= menu.y))
  }
  await expect.poll(apart, { timeout: 5000 }).toBe(true)
  await p.context().close()
}, 60_000)

// The last words lay on the very chat he had found, and took his tap.
test.skipIf(!ready).each(['iPhone', 'iPad'] as const)('the words lie on none of the chats to pick from: %s', async (device) => {
  const p = await on.open(device)
  try {
    await on.topic(p, 'jump')
    await p.locator('.help-show').tap()
    await p.locator('.walk-card').getByText('Write a few letters').waitFor()
    await p.locator('.sidebar input').first().tap()
    await p.keyboard.type('shell', { delay: 15 })
    await p.locator('.walk-card').getByText('Tap the chat you want').waitFor()
    const row = p.locator('.sidebar').getByText('Slow shell startup').first(), box = (await row.boundingBox())!
    await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await expect.poll(() => p.locator('.app > .chat .chat-header').textContent()).toContain('Slow shell startup')
  } finally { await p.context().close() }
}, 60_000)

// The list a phone's page came from still lies under it: that is no way back to the step before.
test.skipIf(!ready)('what this hub has no more is said in words, also a step further in', async () => {
  const p = await on.open('iPhone')
  try {
    await p.context().route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [{ id: 'security-level', group: 'security', state: 'done', title: 'Security level', line: 'Level 3 of 4. Every browser pairs.' }] } }))
    await on.topic(p, 'every-browser')
    expect((await goThrough(p, 'every-browser', { touch: true, names: [] })).trail.at(-1)).toBe('Every browser pairs already, or no other device is signed in yet.')
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready).each(SCREENS)('with the newest message in the Inbox already, the way goes by the one before it: %s', async (device) => {
  const topic = TOPICS.find((t) => t.id === 'bookmark')!
  for (const text of ['Thank you', 'That is all for today']) await on.hub.say(on.hub.busy.id, text)
  for (let n = 0; n < 2; n++) expect((await way(device, topic))?.wrong).toEqual([])
}, 120_000)

// The rows under it come late: the page ended there when it was brought, so it stood at the foot.
test.skipIf(!ready)('a row stands in the middle of its page also when the page has grown since', async () => {
  const p = await on.open('computer')
  try {
    await on.topic(p, 'move')
    await p.evaluate(`(() => {
      const from = performance.now(), hidden = new Set(); let ends = 0
      const look = () => {
        const row = [...document.querySelectorAll('.settings-layer :is(.settings-item, .settings-list-row, .extra-row)')].find((el) => el.textContent.includes('Move from Discord'))
        if (row && !ends && document.querySelector('.walk-card')?.textContent.includes('Move from Discord')) ends = performance.now()
        if (ends && performance.now() - ends > 400) { for (const el of hidden) el.style.display = ''; window.grown = hidden.size; return }
        if (row) for (let e = row; e && !e.matches('[role=dialog], .settings-layer'); e = e.parentElement) for (let n = e.nextElementSibling; n; n = n.nextElementSibling) if (!n.contains(row) && getComputedStyle(n).display !== 'none' && n.compareDocumentPosition(row) & 2) { n.style.display = 'none'; hidden.add(n) }
        requestAnimationFrame(look)
      }
      look()
    })()`)
    expect((await goThrough(p, 'move', { touch: false, names: [] })).wrong).toEqual([])
    await expect.poll(() => p.evaluate('window.grown ?? 0')).toBeGreaterThan(0)
    await expect.poll(() => p.evaluate(`(() => {
      const row = [...document.querySelectorAll('.settings-layer :is(.settings-item, .settings-list-row, .extra-row)')].find((el) => el.textContent.includes('Move from Discord')), r = row.getBoundingClientRect()
      let list = row.parentElement; while (!(list.scrollHeight > list.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(list).overflowY))) list = list.parentElement
      const l = list.getBoundingClientRect(), left = list.scrollHeight - list.clientHeight - list.scrollTop
      return left < 2 ? 0 : Math.round(Math.abs((r.top + r.bottom) / 2 - (l.top + l.bottom) / 2))
    })()`)).toBeLessThan(30)
  } finally { await p.context().close() }
}, 120_000)

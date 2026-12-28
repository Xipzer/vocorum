// One press on an update does all of it by itself: the hub, its new screens and, on a computer, the app. The page comes back to
// where it was and says that it is up to date. On a made-up hub, with a made-up app around the page (update-way-kit.ts).
// Both engines (FOLD_ENGINE=webkit).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import type { HubPaths } from '../src/config.ts'
import { apply, Updates } from '../src/updates.ts'
import { behaviour } from './fold-kit.ts'
import { inTurn, pairedDevice } from './helpers.ts'
import { leaps, watchPages, type Leap } from './leaps-kit.ts'
import { NEWS, openUpdates, openWay, SCREENS, screensOf, startWay, type Kind, type Shell, type Way } from './update-way-kit.ts'

// The updater is its own process; here it runs in this one.
vi.mock('../src/discord/local.ts', async (original) => ({ ...(await original<object>()), detach: async (paths: HubPaths) => void apply(paths, paths.root) }))

const TIMES = { looks: 0, build: 500, tries: 400, leaves: 400, away: 900, watches: 600, signed: 'before' } as const
let way: Way, shell: Shell
beforeAll(async () => { if (behaviour) way = await startWay(TIMES) }, 180_000)
const begin = async () => {
  if (!behaviour) return
  frames = []
  leapt = []
  stood = undefined
  Object.assign(way.times, TIMES)
  await way.back()
}
const end = async () => {
  await shell?.page.context().close().catch(() => {})
  vi.restoreAllMocks()
}
beforeEach(begin, 60_000)
afterEach(end)
afterAll(() => way?.stop())
const check = (name: string, run: () => Promise<void>) => test.skipIf(!behaviour)(name, () => run().catch(async (error: unknown) => {
  // On a computer that drew nothing for half a second the parts begin to glide late, and not together: what was filmed then says
  // nothing of the page.
  if (!frames.some((f) => f.still > 500)) throw error
  await end()
  await begin()
  await run()
}), 120_000)
/** A whole update with something else on its way: there are many of these, and a round takes a few (at the end of this file). */
const turns: Array<Parameters<typeof check>> = []
const turn = (...one: Parameters<typeof check>) => void turns.push(one)

/** What stands on the page, or in the dialog, whenever it changes. `held`: the picture of the page before lies over it. */
type Frame = { ms: number; /** The longest this page drew nothing by now, with the update on it (ms). */ still: number; page: number; held: boolean; shown: boolean; label: string; note: string; says: string; on: boolean; bar: number | null; /** How clearly the bar shows, 1 at its clearest. */ clear: number; news: boolean; here: string; pill: boolean; /** His own profile, a card under Settings on a phone. */ under: string; at: Record<string, number> }
let frames: Frame[], leapt: Leap[], /** How it stood right before those. */ stood: Frame | undefined
/** What was filmed until now is of no interest. */
const anew = () => {
  stood = frames.at(-1)
  frames.length = leapt.length = 0
}
const film = () => {
  let last = '', before = 0, still = 0
  const look = () => {
    requestAnimationFrame(look)
    const root = document.documentElement, view = document.querySelector('.update-check, .updates-page'), at: Record<string, number> = {}
    const row = view?.querySelector('.settings-item') ?? view, fill = view?.querySelector<HTMLElement>('.update-progress > i')
    const button = view?.querySelector<HTMLButtonElement>('.settings-item .button, .modal-footer .button:last-child')
    const place = (name: string, el?: Element | null) => { if (el) at[name] = Math.round(el.getBoundingClientRect().top) }
    if (view && before) still = Math.max(still, performance.now() - before)
    before = view ? performance.now() : 0
    const card = document.querySelector('.self-sheet')?.getBoundingClientRect()
    const label = row?.querySelector('.settings-label [role=status], .update-label')
    place('heading', label)
    place('button', button)
    place('bar', fill)
    place('news', view?.querySelector('.changelog'))
    // The automatic updates: a part that unfolds, or on a phone a row with a page behind it.
    place('next', view?.querySelector('.update-auto, .settings-group > .settings-item.opens'))
    let clear = 1
    for (let el: Element | null | undefined = fill; el && el !== row; el = el.parentElement) clear *= Number(getComputedStyle(el).opacity)
    const now = JSON.stringify({
      page: performance.timeOrigin, held: root.dataset['back'] !== undefined, shown: view !== null, label: label?.textContent ?? '',
      note: row?.querySelector('.settings-item-note, .update-note')?.textContent ?? '', says: button?.textContent ?? '', on: button?.disabled ?? false,
      bar: fill ? Math.round(fill.offsetWidth / fill.parentElement!.clientWidth * 200) / 2 : null, clear: Math.round(clear * 10) / 10, news: view?.querySelector('.changelog') != null,
      here: view?.querySelector('.update-state')?.textContent ?? '', pill: document.querySelector('.offline-notice') !== null, under: card ? `${Math.round(card.left)} ${Math.round(card.top)}` : '', at,
    })
    if (now !== last) (window as unknown as { tellFrame: (frame: string, ms: number, still: number) => void }).tellFrame(last = now, Date.now(), still)
  }
  requestAnimationFrame(look)
}

/** A window of this kind, filmed from its first drawing on. */
async function open(kind: Kind, options: Parameters<typeof openWay>[2] = {}, hash = '') {
  shell = await openWay(way, kind, options)
  await shell.page.context().exposeFunction('tellFrame', (frame: string, ms: number, still: number) => { frames.push({ ...JSON.parse(frame), ms, still } as Frame) })
  await shell.page.context().addInitScript(film)
  // Not the devices at its end: what is known of another one changes its word, and that word's own width.
  await watchPages(shell.page.context(), '.updates-page > :not(:last-child, :has(.update-state))', (leap) => leapt.push(leap))
  await way.f.go(shell.page, hash)
  shell.loads = 0
  return shell
}
// WebKit ends such words with a line of their own.
const words = async (of: Locator) => (await of.innerText()).trim()
const status = () => words(shell.page.locator('.updates-page .settings-item-text').first()).catch(() => '')
const button = (p: Page = shell.page) => p.locator('.updates-page .settings-item').first().locator('button.button')
const says = (what: string | RegExp, timeout = 40_000) => expect.poll(status, { timeout, interval: 40 }).toMatch(what)
/** Presses the one button, filmed from there on. */
async function press(name: string) {
  await expect.poll(() => words(button())).toBe(name)
  await expect.poll(() => button().isEnabled()).toBe(true)
  await shell.page.waitForTimeout(400)
  anew()
  await button().click()
}
const rests = () => shell.page.waitForTimeout(900)
const changes = <T,>(all: T[]) => all.filter((x, i) => x !== all[i - 1])

/** Each part goes to its place the one way, from how it stood before the press to the end of the update, and from there to how it
 *  stands after it. The recorder of leaps takes a jump away and a glide back for a move that is led.
 *  `most`: how far beside that way after it. (During it a text gets shorter over a bar that comes in: their two clocks part a little.) */
function straight(most = 20) {
  const seen = frames.filter((f) => !f.held && f.shown), end = seen.findLastIndex((f) => f.label === 'Updating Vocorum')
  const during = [...(stood ? [stood] : []), ...seen.slice(0, end + 1)], after = seen.slice(end)
  for (const [over, far] of [[during, 20], [after, most]] as const) for (const part of ['heading', 'button', 'bar', 'news', 'next']) {
    const at = changes(over.flatMap((f) => f.at[part] ?? []))
    const beside = at.reduce((sum, y, i) => sum + Math.abs(y - (at[i - 1] ?? y)), 0) - Math.abs((at.at(-1) ?? 0) - (at[0] ?? 0))
    expect(beside, `${over === during ? 'during' : 'after'} it ${part}: ${at.join(' ')}`).toBeLessThanOrEqual(far)
  }
  const clear = (over: Frame[]) => over.flatMap((f) => (f.bar === null ? [] : [f.clear]))
  expect([clear(during).filter((now, i, all) => now < all[i - 1]!), clear(after).filter((now, i, all) => now > all[i - 1]!)]).toEqual([[], []])
}

/** Nothing leapt, and that was looked for: in the page he is on by now a leap made on purpose is still found. */
async function noLeap() {
  expect(leapt).toEqual([])
  await leaps(shell.page)
}

/** What he sees from his press on: one update, which only goes forward, on a page that stays as it is. */
async function oneMove(said: string, { restarts = false } = {}) {
  const seen = frames.filter((f) => !f.held && f.shown), under = seen.filter((f) => f.label === 'Updating Vocorum')
  // No start of the app and no other view in between, except where the app itself starts again.
  if (!restarts) expect(frames.filter((f) => !f.held && !f.shown)).toEqual([])
  const labels = changes(seen.map((f) => f.label)).filter((l) => l !== 'Checking for updates')
  expect(labels.slice(labels.indexOf('Updating Vocorum'))).toEqual(['Updating Vocorum', 'Vocorum is up to date'])
  const notes = changes(under.map((f) => f.note))
  expect(notes.join(' ')).not.toMatch(/hub|screens|reconnect/i)
  // Nothing is said twice: also the new page goes on where the one before it was.
  expect(notes).toEqual([...new Set(notes)])
  // The button keeps its words, and waits.
  expect([...new Set(under.map((f) => `${f.says} ${f.on}`))]).toEqual([`${said} true`])
  // One bar, forward only, to its end.
  const bar = seen.flatMap((f) => (f.bar === null ? [] : [f.bar]))
  expect(bar.filter((at, i) => i > 0 && at < bar[i - 1]! - 0.5)).toEqual([])
  expect(bar.at(-1)).toBe(100)
  // Each stands in its one place, the bar and what is under it as soon as it has come in.
  for (const [part, ms] of [['heading', 0], ['button', 0], ['bar', 1000], ['news', 1000], ['next', 1000]] as const) expect([part, ...new Set(under.filter((f) => f.ms >= under[0]!.ms + ms).map((f) => f.at[part]).filter((at) => at !== undefined))]).toHaveLength(2)
  straight()
  expect([...new Set(seen.map((f) => f.under))]).toHaveLength(1)
  // What is new stays to be read until the end.
  expect(under.every((f) => f.news)).toBe(true)
  await noLeap()
}

check('what reads the page here sees a leap in this engine, and takes a glide for none', async () => {
  const { page } = await open('phone')
  await openUpdates(page)
  await says('Update available')
  await rests()
  for (const glides of [false, true]) {
    leapt.length = 0
    await page.locator('.updates-page > :has(> .settings-item.opens)').first().evaluate((el: HTMLElement, glides) => {
      el.style.translate = el.style.translate ? '' : '0 40px'
      if (glides) el.animate([{ translate: '0 40px' }, { translate: 'none' }], 300)
    }, glides)
    await rests()
    expect(leapt.map((l) => l.y)).toEqual(glides ? [] : [40])
  }
  await leaps(page)
})

for (const [kind, what] of inTurn([['phone', 'in the app on a phone'], ['tablet', 'in the app on a tablet'], ['browser', 'in a browser'], ['computer', 'in the app on a computer, which has a new version too']] as const, 2))
  check(`one press on Update now does the whole update, ${what}`, async () => {
    const offer = kind === 'computer' ? '0.2.80' : null
    const { page } = await open(kind, { offer })
    await openUpdates(page)
    await says('Update available')
    await press('Update now')
    await says(/^Vocorum is up to date\nUpdated just now\.$/)
    await rests()
    await oneMove('Update now', { restarts: Boolean(offer) })
    // One press and one move to the new screens; and the app starts again only for its own version.
    expect([shell.posts, way.installs, shell.applied, shell.loads, shell.installed]).toEqual([1, 1, kind === 'browser' ? 0 : 1, offer ? 2 : 1, offer ? 1 : 0])
    expect(await screensOf(way, shell.page)).toBe(SCREENS.new)
    expect(await words(button())).toBe('Check now')
    expect(await shell.page.locator('.changelog, .update-progress').count()).toBe(0)
    expect(await shell.page.evaluate(() => localStorage.getItem('update:press') ?? sessionStorage.getItem('update:press'))).toBeNull()
    // Nor does this device say that something waits for its next opening.
    if (kind === 'phone') expect([...new Set(frames.filter((f) => !f.held && f.here).map((f) => f.here))]).toEqual(['Current'])
    // Offered no more, also to who comes later.
    await shell.reopen('')
    await openUpdates(shell.page)
    await says('Vocorum is up to date')
    expect([shell.posts, way.installs]).toEqual([1, 1])
  })

turn('Check now is the same press: what it finds goes in at once', async () => {
  way.published = false
  await way.hub.updates.check()
  const { page } = await open('phone')
  await openUpdates(page)
  await says('Vocorum is up to date')
  way.published = true
  await press('Check now')
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Check now')
  expect([shell.posts, way.installs, shell.applied, shell.loads]).toEqual([1, 1, 1, 1])
})

check('with nothing new, Check now says so, and that is all', async () => {
  way.published = false
  await way.hub.updates.check()
  way.times.looks = 700
  const { page } = await open('phone')
  await openUpdates(page)
  await press('Check now')
  await says(/^Checking for updates\n/)
  await says(/^Vocorum is up to date\nChecked just now\.$/)
  await rests()
  expect(changes(frames.map((f) => f.label))).toEqual(['Checking for updates', 'Vocorum is up to date'])
  expect([shell.posts, way.installs, shell.applied, shell.loads]).toEqual([0, 0, 0, 0])
  expect([frames.filter((f) => f.bar !== null), leapt]).toEqual([[], []])
})

turn('a version with nothing new in its screens is done as the hub is back', async () => {
  way.times.signed = 'same'
  const { page } = await open('phone')
  await openUpdates(page)
  await press('Update now')
  await expect.poll(() => way.runs, { timeout: 40_000 }).toBe(NEWS[0]!.commit)
  await says(/^Vocorum is up to date\nUpdated just now\.$/, 8000)
  await rests()
  await oneMove('Update now')
  expect([shell.posts, way.installs, shell.applied, shell.loads]).toEqual([1, 1, 0, 0])
})

turn('screens that are signed a little later are waited for, and taken with the one move', async () => {
  way.times.signed = 3000
  const { page } = await open('phone')
  await openUpdates(page)
  // The app fetches them behind what else he does, until he waits for them.
  expect(shell.hurried).toBe(false)
  await press('Update now')
  await says('Loading the new version.')
  expect(shell.hurried).toBe(true)
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Update now')
  expect([shell.posts, way.installs, shell.applied, shell.loads]).toEqual([1, 1, 1, 1])
  expect(await screensOf(way, shell.page)).toBe(SCREENS.new)
})

turn('screens that do not come within a minute: it is up to date, and takes them later by itself', async () => {
  way.times.signed = 'never'
  shell = await openWay(way, 'phone')
  await shell.page.clock.install()
  await way.f.go(shell.page, '')
  shell.loads = 0
  await openUpdates(shell.page)
  await press('Update now')
  await says('Loading the new version.')
  await shell.page.clock.fastForward(40_000)
  await rests()
  expect(await status()).toContain('Loading the new version.')
  await shell.page.clock.fastForward(21_000)
  await says(/^Vocorum is up to date\nUpdated just now\.$/, 5000)
  expect([shell.posts, shell.applied, shell.loads]).toEqual([1, 0, 0])
  // They come after all: he finds them as he next opens the app.
  way.sign(SCREENS.new, NEWS[0]!.commit)
  await expect.poll(() => shell.ready).toBe(SCREENS.new)
  await rests()
  expect(shell.loads).toBe(0)
  await shell.page.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:resumed', { detail: { hiddenMs: 60_000 } })))
  await expect.poll(() => shell.loads).toBe(1)
  expect(shell.applied).toBe(1)
})

// WebKitGTK, painting in software as it does there, draws nothing more in a window whose page was kept as a picture. No browser
// here shows that: what counts is that none is asked for.
for (const [kind, kept] of [['computer', true], ['linux', false]] as const)
  turn(`the page before stays as a picture over the move ${kept ? 'in the app on a computer' : 'nowhere in the app on Linux'}`, async () => {
    const { page } = await open(kind)
    await page.evaluate(() => addEventListener('pageswap', (e) => localStorage.setItem('test:picture', String(e.viewTransition !== null))))
    await openUpdates(page)
    await press('Update now')
    await says(/^Vocorum is up to date\nUpdated just now\.$/)
    expect(shell.applied).toBe(1)
    expect(await shell.page.evaluate(() => localStorage.getItem('test:picture'))).toBe(String(kept))
  })

turn('a press waits a minute for the screens of its version, and not one more on each page it moves to', async () => {
  way.times.signed = 'never'
  const { page } = await open('computer', { offer: '0.2.80' })
  // Time goes by at once: on this page's clocks, and for the pages after it on the wall clock alone, as each counts its own time
  // from nothing. With page.clock it goes on counting, and a minute that begins anew is not seen.
  const later = async (ms: number) => {
    const by = ([ms, own]: readonly [number, boolean]) => {
      const wall = Date.now, since = performance.now
      Date.now = () => wall() + ms
      if (own) performance.now = () => since.call(performance) + ms
    }
    await page.context().addInitScript(by, [ms, false] as const)
    await page.evaluate(by, [ms, true] as const)
  }
  await openUpdates(page)
  await press('Update now')
  await expect.poll(() => way.runs, { timeout: 40_000 }).toBe(NEWS[0]!.commit)
  await says('Loading the new version.')
  // Newer screens than its own are out, but not those of the version the hub runs, which stay on their way.
  const index = path.join(way.app[SCREENS.new]!, 'index.html'), html = fs.readFileSync(index, 'utf8')
  fs.writeFileSync(index, `${html}<!-- others -->`)
  try {
    way.sign(SCREENS.new, NEWS[0]!.commit)
    await expect.poll(() => shell.ready).toBe(SCREENS.new)
    await later(40_000)
    await page.waitForTimeout(1500)
    expect(shell.applied).toBe(0)
    await later(21_000)
    await expect.poll(() => shell.applied, { timeout: 15_000 }).toBe(1)
    await expect.poll(() => shell.installed, { timeout: 15_000 }).toBe(1)
    await says(/^Vocorum is up to date\nUpdated just now\.$/, 15_000)
  } finally { fs.writeFileSync(index, html) }
})

turn('a hub that is away for longer is said by the update alone, and not by the connection over it as well', async () => {
  way.times.away = 13_000
  const { page } = await open('phone')
  await openUpdates(page)
  await press('Update now')
  await says('Restarting.')
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Update now')
  expect(frames.filter((f) => f.pill)).toEqual([])
})

turn('while somebody is in a call the press waits and says so, and goes on by itself as the call ends', async () => {
  let people = 2
  vi.spyOn(way.hub.voice, 'holding').mockImplementation(() => people)
  const { page } = await open('phone')
  await openUpdates(page)
  await press('Update now')
  await says(/^Updating Vocorum\nWaits for a call to end\.$/)
  await page.waitForTimeout(1500)
  expect(way.installs).toBe(0)
  people = 0
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Update now')
  expect([shell.posts, way.installs, shell.loads]).toEqual([1, 1, 1])
})

turn('nothing he does meanwhile is cut: the page waits for his upload, and for what he types', async () => {
  way.times.signed = 6000
  let upload = () => {}
  const { page } = await open('tablet', {}, `#/c/${way.f.demo.website.id}`)
  await page.route('**/client/uploads**', async (route) => {
    await new Promise<void>((done) => { upload = done })
    await route.fallback()
  })
  const box = page.locator('.composer textarea').first()
  const toChat = async () => {
    while (await page.locator('.settings-layer, .self-sheet').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(500) }
  }
  await openUpdates(page)
  await press('Update now')
  await says('Loading the new version.')
  await toChat()
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('made up') })
  await box.press('Enter')
  await openUpdates(page)
  await says(/^Updating Vocorum\nWaits for the upload to finish\.$/)
  await rests()
  expect([way.runs, shell.applied, shell.loads]).toEqual([NEWS[0]!.commit, 0, 0])

  // Back in the chat he begins to write.
  await toChat()
  await box.fill('half a thought')
  upload()
  await page.waitForTimeout(2500)
  expect([shell.applied, shell.loads]).toEqual([0, 0])
  await box.blur()
  await expect.poll(() => shell.loads, { timeout: 20_000 }).toBe(1)
  await expect.poll(() => shell.page.locator('.composer textarea').first().inputValue()).toBe('half a thought')
  expect(await screensOf(way, shell.page)).toBe(SCREENS.new)
  // He was not on Updates any more, so it does not open there.
  expect(await shell.page.locator('.updates-page').count()).toBe(0)
  expect([shell.posts, way.installs, shell.applied]).toEqual([1, 1, 1])
})

turn('an app closed on the way goes on as it is opened again, without a second press', async () => {
  way.times.signed = 1500
  const { page } = await open('phone')
  await openUpdates(page)
  await press('Update now')
  await says('Restarting.')
  await shell.reopen('')
  await expect.poll(() => way.runs, { timeout: 40_000 }).toBe(NEWS[0]!.commit)
  await expect.poll(() => screensOf(way, shell.page).catch(() => 0), { timeout: 40_000 }).toBe(SCREENS.new)
  await expect.poll(() => shell.page.evaluate(() => localStorage.getItem('update:press')).catch(() => ''), { timeout: 20_000 }).toBeNull()
  await openUpdates(shell.page)
  await says(/^Vocorum is up to date\n/)
  expect([shell.posts, way.installs]).toEqual([1, 1])
})

// Before its first look a hub has no line under the heading: that box is younger there than the list it stands in.
for (const looked of inTurn([true, false], 1)) check(`an update that fails says so and stands still, and Try again is a press like the first${looked ? '' : ', on a hub that had not looked for one yet'}`, async () => {
  if (!looked) await way.back(false)
  way.fails = 'The new version did not start.'
  const { page } = await open('phone')
  await openUpdates(page)
  await says(looked ? 'Update available' : /^Not checked yet$/)
  await rests()
  await press(looked ? 'Update now' : 'Check now')
  await says(/^Update unsuccessful\nThe hub kept its previous version\. The new one did not start on a copy of your data, so it was not put in\. Try again later, or wait for the next one\.$/)
  await rests()
  expect(leapt).toEqual([])
  // The words first, and the bar goes after them.
  straight(40)
  expect(Math.max(...frames.map((f) => f.bar ?? 0))).toBeLessThan(100)
  expect([shell.posts, way.installs, shell.loads, await page.locator('.changelog').count()]).toEqual([1, 1, 0, 1])
  way.fails = null
  await press('Try again')
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Try again')
  expect([shell.posts, way.installs, shell.loads]).toEqual([2, 2, 1])
})

for (const [whose, old] of inTurn([['somebody else', { owner: 'another hub', at: Date.now() }], ['long ago', { owner: null, at: Date.now() - 31 * 60_000 }]] as const, 1))
  check(`the press of ${whose} is not gone on with`, async () => {
    const kept = { said: 'Update now', offered: true, news: [], step: 'start', first: 0, share: 0, run: null, app: null, back: null, ...old }
    const { page } = await open('phone', { storage: { 'update:press': JSON.stringify(kept) } })
    await openUpdates(page)
    await says('Update available')
    await page.waitForTimeout(2500)
    expect([await button().isEnabled(), shell.posts, way.installs]).toEqual([true, 0, 0])
    expect(await page.evaluate(() => localStorage.getItem('update:press'))).toBeNull()
  })

turn('an update pressed on another device shows its bar here, and leaves this page as it is', async () => {
  const { page } = await open('phone')
  await openUpdates(page)
  await says('Update available')
  await rests()
  anew()
  await (await pairedDevice(way.hub, 'studio')).fetch('/client/hub/update', { method: 'POST', json: {} })
  await says('Updating Vocorum')
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Update now')
  await expect.poll(() => shell.ready).toBe(SCREENS.new)
  expect([shell.posts, shell.applied, shell.loads]).toEqual([0, 0, 0])
  // Here the new screens are there as he next opens the app, as ever, and the page says so as he comes to it.
  await page.goBack()
  await page.locator('.updates-page').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Updates', exact: true }).click()
  await expect.poll(() => words(page.locator('.update-state').first())).toBe('Updates when it opens')
})

turn('with an older hub and in an older app a press installs, and is done as the hub is back', async () => {
  const real = Updates.prototype.summary
  vi.spyOn(Updates.prototype, 'summary').mockImplementation(function (this: Updates) {
    const { waits: _, ...rest } = real.call(this), { screens: __, ...reach } = rest.reach
    return { ...rest, reach } as unknown as ReturnType<typeof real>
  })
  way.times.signed = 'never'
  const { page } = await open('phone', { knows: false, features: [] })
  await openUpdates(page)
  await press('Update now')
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await oneMove('Update now')
  expect([shell.posts, way.installs, shell.loads]).toEqual([1, 1, 0])
})

turn("Check for Updates in the app's own menu is that press as well, and its dialog is there again after it", async () => {
  await open('computer')
  await shell.choose()
  const card = () => shell.page.getByRole('dialog', { name: 'Vocorum updates' })
  await card().getByText('Updating Vocorum').waitFor()
  await expect.poll(() => card().innerText().catch(() => ''), { timeout: 40_000 }).toMatch(/Installed on this device: 0\.2\.70\s+Vocorum is up to date\s+Updated just now\./)
  await rests()
  const seen = frames.filter((f) => !f.held && f.shown)
  expect(changes(seen.map((f) => f.label)).filter((l) => l !== 'Checking for updates')).toEqual(['Updating Vocorum', 'Vocorum is up to date'])
  const bar = seen.flatMap((f) => (f.bar === null ? [] : [f.bar]))
  expect([bar.filter((at, i) => i > 0 && at < bar[i - 1]! - 0.5), bar.at(-1)]).toEqual([[], 100])
  // The page before and the one after it show the dialog in the same place.
  const pages = [...new Set(seen.map((f) => f.page))].map((page) => seen.filter((f) => f.page === page))
  expect(pages).toHaveLength(2)
  expect(pages[1]![0]!.at).toEqual(pages[0]!.at(-1)!.at)
  expect([shell.posts, way.installs, shell.applied, shell.loads]).toEqual([1, 1, 1, 1])
  await card().getByRole('button', { name: 'Close' }).last().click()
  await card().waitFor({ state: 'detached' })
})

turn('where the picture of the page before is not kept, the start shows its sign as any other', async () => {
  await open('phone')
  const signs: boolean[] = []
  await shell.page.context().exposeFunction('tellSign', (seen: boolean) => { signs.push(seen) })
  await shell.page.context().addInitScript(() => {
    addEventListener('pagereveal', (e) => (e as PageRevealEvent).viewTransition?.skipTransition())
    const look = () => {
      const sign = document.querySelector('.splash > *')
      if (sign) (window as unknown as { tellSign: (seen: boolean) => void }).tellSign(getComputedStyle(sign).visibility === 'visible')
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await openUpdates(shell.page)
  await press('Update now')
  await expect.poll(() => shell.loads, { timeout: 40_000 }).toBe(1)
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  expect(signs.length).toBeGreaterThan(0)
  expect(signs).not.toContain(false)
})

check('a press tells the app at once to fetch what is new, also where the look for its own version fails', async () => {
  await open('computer')
  // The page looks at the app by itself as a version it has heard of is gone: one it never heard of it does not miss.
  await openUpdates(shell.page)
  await says('Update available')
  way.published = false
  await way.hub.updates.check()
  await expect.poll(() => shell.asked).toContain('check_app_update')
  await shell.page.waitForTimeout(500)
  shell.silent = true
  shell.hurried = false
  await press('Check now')
  await expect.poll(() => shell.page.locator('.error-pill [data-words]').getAttribute('data-words')).toMatch(/^Couldn.t check for updates/)
  expect(shell.hurried).toBe(true)
})

turn('the page is back at the place it was scrolled to, and Back leads on from there as before', async () => {
  const { page } = await open('phone')
  await openUpdates(page)
  await page.setViewportSize({ width: 393, height: 420 })
  await rests()
  const scrolled = () => shell.page.evaluate(() => { for (let el = document.querySelector('.updates-page'); el; el = el.parentElement) if (el.scrollTop) return Math.round(el.scrollTop); return 0 })
  await press('Update now')
  await says('Installing.')
  // (So far that the bar, which folds away in the end, lies above what he sees.)
  await page.evaluate(() => { for (let el = document.querySelector('.updates-page'); el; el = el.parentElement) el.scrollTop = 100 })
  expect(await scrolled()).toBe(100)
  // His own scrolling is told as a leap too, on a busy computer a good while after it.
  await expect.poll(() => leapt.map((l) => l.y)).toContain(-100)
  leapt.length = 0
  await expect.poll(() => shell.loads, { timeout: 40_000 }).toBe(1)
  await says(/^(Updating Vocorum|Vocorum is up to date)\n/)
  // What stands at the top of his view: a line above that goes as the update ends, and takes nothing of it along.
  const card = () => shell.page.evaluate(() => document.querySelector('.updates-page .settings-item')!.getBoundingClientRect().bottom), stood = await card()
  expect(await scrolled()).toBe(100)
  await says(/^Vocorum is up to date\nUpdated just now\.$/)
  await rests()
  await noLeap()
  expect(Math.abs(await card() - stood)).toBeLessThan(1)
  await page.goBack()
  await page.locator('.updates-page').waitFor({ state: 'detached' })
  await page.locator('.settings-phone-list').waitFor()
})

turn('what he reads behind the page is there again where he was in it, stays when the update is done, and Back leads on from there', async () => {
  const { page } = await open('phone')
  await openUpdates(page)
  await page.setViewportSize({ width: 393, height: 300 })
  await press('Update now')
  await says('Installing.')
  await page.getByRole('button', { name: /^Show all 5 / }).click()
  const reads = () => shell.page.evaluate(() => {
    const el = document.querySelector('.settings-behind > .behind')
    return el && [el.querySelector('h1')!.textContent, el.querySelectorAll('li').length, Math.round(el.querySelector('.settings-content')!.scrollTop), Math.round(el.getBoundingClientRect().left)]
  })
  await rests()
  await page.locator('.behind .settings-content').evaluate((el) => { el.scrollTop = 40 })
  expect(await reads()).toEqual(["What's New", 5, 40, 0])
  // Each drawing of the next page, once it is seen: it does not come in again.
  await page.context().addInitScript(() => {
    const seen: unknown[] = Object.assign(window, { seen: [] }).seen
    const look = () => {
      const el = document.querySelector('.updates-page') && document.documentElement.dataset['back'] === undefined && (document.querySelector('.settings-behind > .behind') ?? 'gone')
      if (el) seen.push(el === 'gone' ? el : Math.round((el as Element).getBoundingClientRect().left))
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await expect.poll(() => shell.loads, { timeout: 40_000 }).toBe(1)
  // (The page under it is not drawn, and says nothing to who reads what is seen.)
  await expect.poll(() => page.locator('.updates-page .settings-item-text').first().textContent(), { timeout: 40_000 }).toMatch(/^Vocorum is up to date/)
  await rests()
  expect([await reads(), await page.evaluate(() => [...new Set((window as unknown as { seen: unknown[] }).seen)])]).toEqual([["What's New", 5, 40, 0], [0]])
  await page.goBack()
  await page.locator('.settings-behind > .behind').waitFor({ state: 'detached' })
  expect(await page.locator('.updates-page .changelog').count()).toBe(0)
  await page.goBack()
  await page.locator('.updates-page').waitFor({ state: 'detached' })
  await page.locator('.settings-phone-list').waitFor()
})

for (const one of inTurn(turns, 5)) check(...one)

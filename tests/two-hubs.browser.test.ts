// Two hubs in one app (two-hubs-contract.md, step 4), as the page draws them. Each hub has a page of its own;
// this one knows its own hub, and of the others a name, a count and whether a call runs there. The app's side is
// a stand-in that answers as the app does and writes down what it was asked.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType } from 'discord.js'
import type { Page } from 'playwright-core'
import { IOS_APP_FEATURES, behaviour, engine, ready, soundless, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
const picture = test.skipIf(!stills)
let fold: Fold
let room: { id: string }
beforeAll(async () => {
  if (!ready) return
  fold = await startFold()
  room = await fold.demo.website.guild.channels.create({ name: 'lounge', type: ChannelType.GuildVoice })
}, 90_000)
afterAll(async () => { await fold?.stop() })

type Place = { id: string; name: string; own: boolean; here: boolean; front: boolean; unread: number; call: boolean }
const ATTIC: Place = { id: 'a1', name: 'Attic', own: true, here: true, front: true, unread: 0, call: false }
const STUDIO: Place = { id: 'b2', name: 'Studio', own: false, here: false, front: false, unread: 3, call: false }
const link = (hub: string) => `vocorum://pair?h=${hub}&a=100.64.0.2&p=47443&hp=47080&fp=${'ab'.repeat(32)}&c=ABCDEFGHJK`

type App = { places?: Place[]; feature?: boolean; info?: Record<string, unknown>; known?: unknown; fails?: Record<string, string>; theme?: string; motion?: true }
const shell = ({ places, known, fails }: { places: Place[]; known: unknown; fails: Record<string, string> }) => {
  const w = window as any, inner = w.__TAURI_INTERNALS__.invoke
  w.places = places
  w.asked = []
  w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
    if (/^(hub|pair)/.test(cmd) || cmd === 'voice_open') w.asked.push([cmd, args])
    if (fails[cmd]) throw fails[cmd]
    if (cmd === 'hubs') return w.places
    // Paired, the page starts anew and what was asked is gone with it.
    if (/^pair/.test(cmd)) return new Promise(() => {})
    if (cmd === 'hub_known') return known
    if (cmd === 'hub_name') { w.places = w.places.map((p: any) => (p.here ? { ...p, name: args.name } : p)); window.dispatchEvent(new Event('vocorum-hubs')); return null }
    return inner(cmd, args)
  }
}
async function app(size: Size, { places = [ATTIC, STUDIO], feature = true, info = {}, known = null, fails = {}, theme, motion }: App = {}) {
  const p = await fold.page(size, theme ? { theme } : {}, { touch: size !== 'desktop', ios: true, motion })
  await soundless(p.context())
  await p.context().addInitScript(shell, { places, known, fails })
  const state = { pendingLink: null as string | null }
  const here = places.find((h) => h.here)!
  await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.99', platform: 'ios', paired: true, signedOut: false, origin: 'https://attic.tail1234.ts.net:47443', device: 'iPad', features: [...IOS_APP_FEATURES, 'pair-code', 'scan', ...(feature ? ['two-hubs'] : [])], place: { id: here.id, name: here.name, named: true, others: places.length - 1, new: false }, ...state, ...info } }))
  return { p, open: async (url: string) => { state.pendingLink = url; await p.evaluate(() => window.dispatchEvent(new Event('vocorum-pair-link'))) } }
}
const asked = (p: Page, cmd: string) => p.evaluate((cmd) => (window as any).asked.filter((a: any) => a[0] === cmd).map((a: any) => a[1]), cmd)
const tell = (p: Page, places: Place[]) => p.evaluate((places) => { (window as any).places = places; window.dispatchEvent(new Event('vocorum-hubs')) }, places)
const menuOf = (p: Page, hub: string) => p.getByRole('group', { name: 'Hubs' }).getByRole('button', { name: hub }).click({ button: 'right' })
const rename = async (p: Page) => { await menuOf(p, 'Attic'); await p.getByRole('menuitem', { name: 'Rename' }).click() }
const signedOut = (p: Page) => p.context().route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
const IPAD = { width: 1180, height: 820 }

check('one hub: the rail and the title are as without the feature, and the plus offers another Vocorum', async () => {
  const seen = []
  for (const feature of [false, true]) {
    const { p } = await app(IPAD, { feature, places: [ATTIC] })
    await fold.go(p, '')
    await expect.poll(() => p.title()).toContain('| ')
    seen.push({ title: await p.title(), tiles: await p.locator('.rail .rail-item').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')).filter((l) => l !== 'Add another Vocorum' && l !== 'Add a Server')), hubs: await p.locator('.rail-hub').count() })
    if (feature) {
      const plus = p.locator('.rail').getByRole('button', { name: /^Add a/ })
      await plus.click()
      const more = p.getByRole('dialog').getByRole('button', { name: 'Add another Vocorum' })
      // The dialog's part is read on the press.
      await expect.poll(async () => await more.count() + (await asked(p, 'hub_add')).length).toBe(1)
      if (await more.count()) await more.click()
      await expect.poll(() => asked(p, 'hub_add')).toEqual([{}])
    }
    await p.context().close()
  }
  expect(seen[1]).toEqual(seen[0])
  expect(seen[0]!.hubs).toBe(0)
})

check('two hubs: the rail shows both by name, with the count and the call of the other, and a press goes there', async () => {
  const { p } = await app(IPAD)
  await fold.go(p, '')
  const hubs = p.getByRole('group', { name: 'Hubs' })
  await hubs.waitFor()
  expect(await hubs.locator('.rail-hub-name').allInnerTexts()).toEqual(['Attic', 'Studio'])
  expect(await hubs.locator('[aria-current="true"]').innerText()).toContain('Attic')
  await expect.poll(() => p.title()).toMatch(/\| Attic$/)
  await hubs.getByRole('button', { name: 'Studio, 3 unread', exact: true }).waitFor()
  await tell(p, [ATTIC, { ...STUDIO, unread: 0, call: true }])
  await hubs.getByRole('button', { name: 'Studio, in a call', exact: true }).click()
  expect(await asked(p, 'hub_show')).toEqual([{ id: 'b2' }])
  // Left in the app, the one that stays looks as an app with one hub.
  await tell(p, [ATTIC])
  await hubs.waitFor({ state: 'detached' })
  await expect.poll(() => p.title()).not.toContain('Attic')
  await p.context().close()
})

check('his own name for a hub: changed at its tile, and refused where another hub has it', async () => {
  const { p } = await app(IPAD)
  await fold.go(p, '')
  const tile = p.getByRole('button', { name: 'Attic', exact: true })
  // A press on the open one does nothing.
  await tile.tap()
  await p.waitForTimeout(300)
  expect(await p.locator('[role="dialog"], [role="menu"], .sheet').count()).toBe(0)
  expect(await asked(p, 'hub_show')).toEqual([])
  await rename(p)
  const dialog = p.getByRole('dialog', { name: 'Name this Vocorum' })
  await dialog.getByLabel('Name in this app').fill('Loft')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await dialog.waitFor({ state: 'detached' })
  await p.getByRole('button', { name: 'Loft', exact: true }).waitFor()
  await p.context().close()
  const taken = await app(IPAD, { fails: { hub_name: 'NAME_TAKEN' } })
  await fold.go(taken.p, '')
  await rename(taken.p)
  const again = taken.p.getByRole('dialog', { name: 'Name this Vocorum' })
  await again.getByLabel('Name in this app').fill('Studio')
  await again.getByRole('button', { name: 'Save' }).click()
  await again.getByText('Another hub in this app has that name.').waitFor()
  await taken.p.context().close()
})

check('a pairing link of a new hub asks before anything is added, with its address and a name he can change', async () => {
  const { p, open } = await app(IPAD, { places: [ATTIC] })
  await fold.go(p, '')
  await open(link('studio.tail9.ts.net'))
  const dialog = p.getByRole('dialog', { name: 'Add studio beside Attic?' })
  await dialog.waitFor()
  expect(await dialog.innerText()).toContain('studio.tail9.ts.net, 100.64.0.2')
  expect(await asked(p, 'hub_add')).toEqual([])
  await dialog.getByLabel('Name in this app').fill('Studio')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  expect(await asked(p, 'hub_add')).toEqual([{ link: link('studio.tail9.ts.net'), name: 'Studio' }])
  await p.context().close()
})

check('a link of a hub the app has: Already added, with the way there; with another certificate it is a new one, and says so', async () => {
  const has = await app(IPAD, { known: { id: 'b2', name: 'Studio', changed: false } })
  await fold.go(has.p, '')
  await has.open(link('studio.tail9.ts.net'))
  const dialog = has.p.getByRole('dialog', { name: 'Already added' })
  await dialog.getByRole('button', { name: 'Go to Studio' }).click()
  expect(await asked(has.p, 'hub_show')).toEqual([{ id: 'b2' }])
  expect(await asked(has.p, 'hub_add')).toEqual([])
  await has.p.context().close()
  const changed = await app(IPAD, { known: { id: 'b2', name: 'Studio', changed: true } })
  await fold.go(changed.p, '')
  await changed.open(link('studio.tail9.ts.net'))
  const add = changed.p.getByRole('dialog', { name: 'Add studio beside Attic?' })
  await add.getByText('Studio has this address too, but another certificate.').waitFor()
  await add.getByRole('button', { name: 'go to Studio' }).click()
  expect(await asked(changed.p, 'hub_show')).toEqual([{ id: 'b2' }])
  await changed.p.context().close()
})

check('the first screen of a place just made has a way back; one signed out leads to the other hub and can be removed', async () => {
  for (const fresh of [true, false]) {
    const { p } = await app('phone', { places: [{ ...ATTIC, name: 'Studio', own: false }, { ...STUDIO, name: 'Attic', own: true }], info: { paired: !fresh, signedOut: !fresh, place: { id: 'a1', name: 'Studio', named: true, others: 1, new: fresh } } })
    await signedOut(p)
    await p.goto(`${fold.origin}/`)
    if (fresh) {
      await p.getByRole('heading', { name: 'Add another Vocorum' }).waitFor()
      expect(await p.locator('.login-card').innerText()).toContain('Its owner sends you a link or a code.')
      await p.getByRole('button', { name: 'Cancel' }).click()
      expect(await asked(p, 'hub_add_cancel')).toHaveLength(1)
      expect(await p.getByRole('button', { name: /^Remove/ }).count()).toBe(0)
    } else {
      await p.getByRole('heading', { name: 'Studio' }).waitFor()
      // The ways on are a card of their own, none of them among the ways to add this device again.
      expect((await p.locator('.first-group').last().getByRole('button').allInnerTexts()).map((words) => words.trim())).toEqual(['Go to Attic', 'Add another Vocorum', 'Remove Studio from this app'])
      await p.getByRole('button', { name: 'Go to Attic' }).click()
      expect(await asked(p, 'hub_show')).toEqual([{ id: 'b2' }])
      let out = 0
      await p.context().route('**/client/auth/logout', (r) => { out++; return r.fulfill({ json: { ok: true } }) })
      await p.getByRole('button', { name: 'Remove Studio from this app' }).click()
      const dialog = p.getByRole('alertdialog', { name: 'Remove Studio?' })
      expect(await dialog.innerText()).toContain('Only this app forgets it')
      expect(out).toBe(0)
      await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect.poll(() => out).toBe(1)
    }
    await p.context().close()
  }
})

check('the only hub, signed out here: another can still be added beside it, and it says so where that fails', async () => {
  for (const fails of [{}, { hub_add: 'no room' }] as Array<Record<string, string>>) {
    const { p } = await app('phone', { places: [ATTIC], info: { signedOut: true }, fails })
    await signedOut(p)
    await p.goto(`${fold.origin}/`)
    expect(await p.getByRole('button', { name: /^(Remove|Go to|Cancel)/ }).count()).toBe(0)
    await p.getByRole('button', { name: 'Add another Vocorum' }).click()
    await expect.poll(() => asked(p, 'hub_add')).toEqual([{}])
    if (fails['hub_add']) await p.getByText('Another Vocorum could not be added').waitFor()
    await p.context().close()
  }
  // Nothing was ever added: the first screen is as it was.
  const { p } = await app('phone', { places: [{ ...ATTIC, name: 'New' }], info: { paired: false, origin: null, place: { id: 'a1', name: 'New', named: false, others: 0, new: true } } })
  await signedOut(p)
  await p.goto(`${fold.origin}/`)
  await p.getByRole('heading', { name: 'Add this device' }).waitFor()
  expect(await p.getByRole('button', { name: /Vocorum|Cancel/ }).count()).toBe(0)
  await p.context().close()
})

check('the menu of a hub: this one is renamed or removed, with one question; the other is only gone to', async () => {
  const { p } = await app(IPAD)
  let out = 0
  await p.context().route('**/client/auth/logout', (r) => { out++; return r.fulfill({ json: { ok: true } }) })
  await fold.go(p, '')
  await menuOf(p, 'Studio')
  expect(await p.getByRole('menuitem').allInnerTexts()).toEqual(['Go to Studio'])
  await p.getByRole('menuitem', { name: 'Go to Studio' }).click()
  expect(await asked(p, 'hub_show')).toEqual([{ id: 'b2' }])
  await menuOf(p, 'Attic')
  await p.getByRole('menuitem', { name: 'Remove from this app' }).click()
  const dialog = p.getByRole('alertdialog', { name: 'Remove Attic?' })
  expect(await dialog.innerText()).toContain('gets its updates from it')
  expect(out).toBe(0)
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect.poll(() => out).toBe(1)
  await p.context().close()
})

check('a link that comes to a new, empty place asks too; one he said yes to is added at once', async () => {
  for (const named of [false, true]) {
    const { p } = await app('phone', { places: [{ ...ATTIC, name: 'New', own: false }, { ...STUDIO, name: 'Attic', own: true }], info: { paired: false, origin: null, pendingLink: link('studio.tail9.ts.net'), place: { id: 'a1', name: named ? 'Studio' : 'New', named, others: 1, new: true } } })
    await signedOut(p)
    await p.goto(`${fold.origin}/`)
    if (!named) {
      const dialog = p.getByRole('dialog', { name: 'Add studio beside Attic?' })
      await dialog.waitFor()
      expect(await asked(p, 'pair')).toEqual([])
      await dialog.getByRole('button', { name: 'Add', exact: true }).click()
      await expect.poll(() => asked(p, 'hub_name')).toEqual([{ name: 'studio' }])
    }
    await expect.poll(async () => (await asked(p, 'pair')).length).toBe(1)
    await p.context().close()
  }
})

check('a code of a hub the app has, or of another hub than the one signed out here: said in plain words', async () => {
  for (const [said, words] of [['ALREADY: Attic', 'Attic is in this app already.'], ['OTHER_HUB: Studio', 'That code is for another hub, and this is Studio.']] as const) {
    const { p } = await app('phone', { info: { paired: false, origin: null, place: { id: 'a1', name: 'New', named: false, others: 1, new: true } }, fails: { pair_by_code: said } })
    await signedOut(p)
    await p.goto(`${fold.origin}/`)
    await p.getByRole('button', { name: 'Enter code' }).click()
    await p.getByLabel('Code').fill('ABC123')
    await p.getByRole('button', { name: 'Add this device' }).click()
    await p.getByRole('alert').getByText(words).waitFor()
    await p.context().close()
  }
})

check('his yes to one link is not a yes to the next, also where the first came to nothing', async () => {
  const { p, open } = await app('phone', { fails: { pair: 'BAD_CODE: Pairing code already used or expired' }, places: [{ ...ATTIC, name: 'Studio', own: false }, { ...STUDIO, name: 'Attic', own: true }], info: { paired: false, origin: null, place: { id: 'a1', name: 'Studio', named: true, others: 1, new: true } } })
  await p.context().route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  await p.goto(`${fold.origin}/`)
  await p.getByRole('button', { name: 'Cancel' }).waitFor()
  await open(link('studio.tail9.ts.net'))
  await expect.poll(async () => (await asked(p, 'pair')).length).toBe(1)
  await p.locator('.login [role=alert]').waitFor()
  await open(link('other.tail9.ts.net'))
  await p.getByRole('dialog', { name: 'Add other beside Attic?' }).waitFor()
  expect(await asked(p, 'pair')).toHaveLength(1)
  await p.context().close()
})

check('a long host name fits as a name; a link the app cannot place is asked about, not passed over in silence', async () => {
  const { p, open } = await app(IPAD, { fails: { hub_known: 'BAD_LINK' } })
  await fold.go(p, '')
  await open(link('the-computer-under-the-stairs-of-sam.lan'))
  const dialog = p.getByRole('dialog')
  expect((await dialog.getByLabel('Name in this app').inputValue()).length).toBe(32)
  expect(await dialog.innerText()).toContain('the-computer-under-the-stairs-of-sam.lan, 100.64.0.2')
  await p.context().close()
})

check('two answers of the app in the other order: the page he sees does not take itself for hidden', async () => {
  const { p } = await app(IPAD)
  await fold.go(p, '')
  await p.evaluate(({ away, here }) => {
    const w = window as any, inner = w.__TAURI_INTERNALS__.invoke, answers = [[300, away], [0, here]]
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args: any) => { const next = cmd === 'hubs' && answers.shift(); return next ? new Promise((done) => setTimeout(() => done(next[1]), next[0] as number)) : inner(cmd, args) }
    window.dispatchEvent(new Event('vocorum-hubs'))
    window.dispatchEvent(new Event('vocorum-hubs'))
  }, { away: [{ ...ATTIC, front: false }, { ...STUDIO, front: true }], here: [ATTIC, STUDIO] })
  await p.waitForTimeout(600)
  expect(await p.evaluate(() => document.visibilityState)).toBe('visible')
  await p.context().close()
})

// WebView2 draws no frames for a page behind another, so an exit begun there stood until its last timer: he came back to a question he had answered.
check('a dialog that is leaving when he goes to the other hub is gone at once, and one closed behind it too', async () => {
  const { p } = await app(IPAD, { motion: true })
  await fold.go(p, '')
  // An exit with no end of its own, as without frames.
  await p.addStyleTag({ content: '[data-leaving], [data-leaving] * { animation-duration: 60s !important }' })
  const dialog = p.getByRole('dialog', { name: 'Name this Vocorum' })
  const press = () => dialog.getByRole('button', { name: 'Cancel' }).evaluate((b) => (b as HTMLElement).click())
  const left = () => p.evaluate(() => new Promise<number>((r) => setTimeout(() => r(document.querySelectorAll('[role="dialog"]').length), 50)))
  const goes = async (front: boolean) => {
    await tell(p, [{ ...ATTIC, front }, { ...STUDIO, front: !front }])
    await p.waitForFunction((front) => document.hidden === !front, front)
  }
  await rename(p)
  await press()
  expect(await p.locator('[data-leaving] [role="dialog"]').count(), 'it leaves with its exit').toBe(1)
  await goes(false)
  expect(await left()).toBe(0)
  await goes(true)
  await rename(p)
  await goes(false)
  await press()
  expect(await left()).toBe(0)
  await p.context().close()
})

test.skipIf(!behaviour || engine === 'webkit')('a call here goes on while he is at the other hub: its sound starts again there', async () => {
  const { p } = await app(IPAD)
  await p.context().addInitScript(() => {
    const w = window as any, Real = window.AudioContext
    w.contexts = []
    w.AudioContext = class extends Real { constructor(o?: AudioContextOptions) { super(o); w.contexts.push(this) } }
  })
  await fold.go(p, `#/c/${room.id}`)
  await p.locator('.app').getByRole('button', { name: /^Join/ }).first().click()
  const state = () => p.evaluate(() => (window as any).contexts[0]?.state)
  await expect.poll(state).toBe('running')
  await tell(p, [{ ...ATTIC, front: false }, { ...STUDIO, front: true }])
  await expect.poll(() => p.evaluate(() => document.visibilityState)).toBe('hidden')
  await p.evaluate(() => (window as any).contexts[0].suspend())
  await expect.poll(state).toBe('running')
  await p.context().close()
})

check('a hub without a name of his asks for one once he sees it, not behind the other', async () => {
  const asks = (named: boolean) => ({ place: { id: 'a1', name: 'attic', named, others: 1, new: false } })
  const { p } = await app(IPAD, { places: [ATTIC], info: asks(false) })
  await fold.go(p, '')
  const dialog = p.getByRole('dialog', { name: 'Name this Vocorum' })
  // Another was added: that one shows, and this page is behind it.
  await tell(p, [{ ...ATTIC, front: false }, { ...STUDIO, front: true }])
  await p.waitForTimeout(500)
  expect(await dialog.count()).toBe(0)
  await tell(p, [ATTIC, STUDIO])
  await dialog.waitFor()
  expect(await dialog.getByLabel('Name in this app').inputValue()).toBe('attic')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'detached' })
  // Closed, it keeps the name it had, and is not asked for again.
  expect(await asked(p, 'hub_name')).toEqual([{ name: 'attic' }])
  await tell(p, [{ ...ATTIC, front: false }, { ...STUDIO, front: true }])
  await tell(p, [ATTIC, STUDIO])
  await p.waitForTimeout(500)
  expect(await dialog.count()).toBe(0)
  await p.context().close()
})

check('kept in its window for a call while he is at the other hub, the page knows it is not seen, and what it must not lose', async () => {
  const { p } = await app(IPAD)
  await fold.go(p, '')
  const seen = () => p.evaluate(() => [document.visibilityState, document.hidden])
  expect(await seen()).toEqual(['visible', false])
  await p.locator('.composer [contenteditable="true"], .composer textarea').first().fill('half a sentence')
  await tell(p, [{ ...ATTIC, front: false }, { ...STUDIO, front: true }])
  await expect.poll(seen).toEqual(['hidden', true])
  expect(await p.evaluate(() => document.hasFocus())).toBe(false)
  await expect.poll(() => asked(p, 'hub_stays')).toEqual([{ as: 'kept' }])
  await tell(p, [ATTIC, STUDIO])
  await expect.poll(seen).toEqual(['visible', false])
  await expect.poll(() => asked(p, 'hub_stays')).toEqual([{ as: 'kept' }, { as: null }])
  await p.context().close()
})

check('a call at the other hub: joining here asks first, and only his yes leaves it', async () => {
  const { p } = await app(IPAD, { places: [ATTIC, { ...STUDIO, call: true }] })
  await fold.go(p, '')
  await p.getByRole('group', { name: 'Hubs' }).waitFor()
  await fold.go(p, `#/c/${room.id}`)
  const join = p.locator('.app').getByRole('button', { name: /^Join/ }).first()
  const dialog = p.getByRole('dialog', { name: 'Leave the call at Studio?' })
  await join.click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'detached' })
  expect(await asked(p, 'voice_open')).toEqual([])
  await join.click()
  await dialog.getByRole('button', { name: 'Leave and join' }).click()
  await expect.poll(async () => (await asked(p, 'voice_open')).map((a: any) => a.leaveOther)).toEqual([true])
  await p.context().close()
})

for (const [name, size] of [['desktop', 'desktop'], ['ipad', IPAD], ['phone', 'phone']] as const) for (const theme of ['vocorum', 'light', 'dark'] as const) {
  picture(`pictures: ${name}, ${theme}`, async () => {
    const long = { ...STUDIO, name: 'Marianne’s workshop' }
    const { p, open } = await app(size, { theme, places: [ATTIC, { ...long, call: true }, { ...STUDIO, id: 'c3', unread: 0 }] })
    await fold.go(p, '')
    await p.getByRole('group', { name: 'Hubs' }).waitFor()
    await still(p, `${name}-${theme}-rail`)
    if (size === 'phone') await menuOf(p, 'Attic')
    else await menuOf(p, 'Attic')
    await still(p, `${name}-${theme}-menu`)
    await p.getByRole('menuitem', { name: 'Remove from this app' }).click()
    await p.getByRole('alertdialog').waitFor()
    await still(p, `${name}-${theme}-remove`)
    await p.keyboard.press('Escape')
    await p.getByRole('alertdialog').waitFor({ state: 'detached' })
    await open(link('workshop-in-the-old-mill.tail1234567.ts.net'))
    await p.getByRole('dialog').waitFor()
    await still(p, `${name}-${theme}-add`)
    await p.context().close()
    const first = await app(size, { theme, info: { paired: false, origin: null, place: { id: 'a1', name: 'New', named: false, others: 1, new: true } } })
    await signedOut(first.p)
    await first.p.goto(`${fold.origin}/`)
    await first.p.getByRole('button', { name: 'Cancel' }).waitFor()
    await still(first.p, `${name}-${theme}-first`)
    await first.p.context().close()
    for (const places of [[ATTIC], [ATTIC, STUDIO]]) {
      const out = await app(size, { theme, places, info: { signedOut: true } })
      await signedOut(out.p)
      await out.p.goto(`${fold.origin}/`)
      await out.p.getByRole('button', { name: 'Add another Vocorum' }).waitFor()
      if (places.length > 1) await out.p.getByRole('button', { name: 'Go to Studio' }).waitFor()
      await still(out.p, `${name}-${theme}-out${places.length}`)
      await out.p.context().close()
    }
  })
}

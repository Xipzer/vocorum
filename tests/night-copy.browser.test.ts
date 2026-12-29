// Settings, Backup: the row says how it stands and never more than is so, a folder is chosen and its key shown only after
// a confirm, and the key goes from the screen. The hub's answers are stood in for (tests/night-copy.test.ts has the real ones).

import fs from 'node:fs'
import os from 'node:os'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { BackupView } from '../src/night-copy-types.ts'
import { behaviour, ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const AT = new Date().setHours(3, 32, 0, 0), KEY = 'EXAMP-0EKEY-0MADE-0VPKG-00000-11111'
// What the pictures show; never looked at on the disk.
const HOME = process.env['BACKUP_HOME'] ?? os.tmpdir()
const found = ['Dropbox', 'attic'].map((name) => ({ name, path: `${HOME}/${name}` }))
const good = { at: AT, bytes: 84e6 }
const FULL = 'The disk of the hub’s computer is full. Free some space there: it tries again by itself.'
// The pictures may show another name than the tests.
const OTHER = process.env['BACKUP_OTHER'] ?? 'attic'
const GONE = 'The folder was not there. Plug its drive in, or start its program: the next night catches up.'
/** What a phone's row says of it; all of it stands on the page behind the row. */
const inShort = (why: string) => why.slice(0, why.indexOf('. ') + 1)
const LATE = 'attic has had no backup for 16 days.'
const STATES = {
  never: { choice: 'here' },
  making: { choice: 'here', running: true },
  normal: { choice: 'folder', folder: found[0]!.path, name: 'Dropbox', here: good, there: { at: AT, bytes: 6.8e9 } },
  failed: { choice: 'here', here: { at: AT - 3 * 86_400_000, bytes: 84e6, why: FULL } },
  away: { choice: 'folder', folder: found[1]!.path, name: 'attic', here: good, there: { at: AT - 86_400_000, bytes: 6.8e9, away: true, why: GONE } },
  unkept: { choice: 'folder', folder: found[0]!.path, name: 'Dropbox', key_kept: false, here: good, there: { at: AT, bytes: 6.8e9 } },
  other: { choice: 'folder', folder: `sftp:sam@${OTHER}:/backups/vocorum`, here: good, there: { at: AT, bytes: 6.8e9 } },
  late: { choice: 'folder', folder: found[1]!.path, name: 'attic', here: good, there: { at: AT - 16 * 86_400_000, bytes: 6.8e9, away: true, days: 16, why: GONE } },
  off: { choice: 'off', here: good },
} satisfies Record<string, Partial<BackupView>>

async function open(size: Size, first: Partial<BackupView>, { theme = 'dark', confirms = true as boolean | 'nobody', machine = false, away = false } = {}) {
  const p = await f.page(size, { theme }, { ios: away && ['step-up'] })
  // The iPhone app, with the hub on another computer: a page these tests open themselves is on the hub’s own.
  if (away) await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.70', platform: 'ios', paired: true, signedOut: false, origin: 'https://hub.example', device: 'phone', pendingLink: null, features: ['step-up'] } }))
  const hub = { now: { running: false, looking: false, found, ...first } as BackupView, asked: [] as unknown[] }
  await p.addInitScript(() => {
    const bytes = new Uint8Array([1]).buffer
    Object.assign(window, { PublicKeyCredential: class {} })
    Object.defineProperty(navigator, 'credentials', { value: { get: async () => ({ id: 'AQ', rawId: bytes, type: 'public-key', getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null } }) } })
  })
  if (away) await p.addInitScript((value) => {
    const bridge = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__, { invoke } = bridge
    bridge.invoke = async (cmd, args) => (cmd === 'confirm_step_up' ? { value } : invoke(cmd, args))
  }, KEY)
  await rewriteState(p, (s) => ({ ...s, device: { ...s.device, ...(away && { here: false }) }, confirm_on: confirms === 'nobody' ? [] : [confirms ? { id: s.device.id, name: s.device.name } : { id: 'other', name: 'Sam’s phone' }],
    ...(machine && { machines: [...s.machines, 'loft'], machine_bots: { ...s.machine_bots, loft: { ...Object.values(s.machine_bots ?? {})[0], name: 'Loft PC' } } }) }))
  await p.route(ROUTE, (r) => {
    if (r.request().method() === 'POST') { hub.asked.push('now'); hub.now = { ...hub.now, running: true } }
    if (r.request().method() === 'PUT') { hub.asked.push(r.request().postDataJSON()); hub.now = { ...hub.now, choice: r.request().postDataJSON().choice, folder: undefined } }
    return r.fulfill({ json: hub.now })
  })
  await p.route('**/client/secrets/backup-key{,/*}', (r) => {
    if (r.request().url().endsWith('/kept')) { hub.asked.push('kept'); hub.now = { ...hub.now, key_kept: true }; return r.fulfill({ json: hub.now }) }
    const { challengeId, response, ...body } = r.request().postDataJSON()
    if (r.request().url().endsWith('/confirm')) return r.fulfill({ json: { challengeId: 'c', options: { challenge: 'AQ', allowCredentials: [] } } })
    hub.asked.push({ ...body, confirmed: Boolean(challengeId && response) })
    if (r.request().method() === 'PUT') hub.now = { ...hub.now, choice: 'folder', folder: body.folder, there: undefined, running: true }
    return r.fulfill({ json: { value: KEY, ...(r.request().method() === 'PUT' && hub.now) } })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.evaluate(() => { location.hash = '#/settings/backup' })
  await p.locator('.settings-group').first().waitFor()
  await p.getByRole('radiogroup', { name: 'Every night' }).waitFor()
  if (first.here?.why ?? first.there?.days) {
    await pill(p).waitFor()
    await pill(p).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  }
  return { p, hub, page: p.locator('.settings-content').first() }
}
const ROUTE = /\/client\/backup(\?places)?$/
const pill = (p: Page) => p.locator('.error-pill:not([data-gone])')
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth)

for (const [name, state] of Object.entries(STATES)) for (const size of ['desktop', 'phone', { width: 820, height: 1180 }] as const) for (const theme of ['dark', 'light']) {
  test.skipIf(!ready)(`it says how it stands: ${name}, ${typeof size === 'string' ? size : 'tablet'}, ${theme}`, async () => {
    const { p, page } = await open(size, state, { theme })
    await still(p, `backup-${name}-${typeof size === 'string' ? size : 'tablet'}-${theme}`)
    if (behaviour) {
      const said = await page.innerText()
      const expected = { never: 'None yet. The first comes by itself soon.', making: 'Making one now', normal: '84 MB', unkept: 'Without it nobody can open the backup.', failed: FULL, away: GONE, late: GONE, other: 'With the files. A drive, cloud or computer.', off: 'The last one is from' }[name]!
      const line = size === 'phone' && (expected === FULL || expected === GONE) ? inShort(expected) : null
      expect(said).toContain(line ?? expected)
      if (line) expect(said).not.toContain(expected)
      // He reads it on a phone as well, which is not the hub's.
      expect(said).not.toMatch(/this computer/i)
      expect(said.includes('Making one now')).toBe(name === 'making')
      if (name === 'normal') expect(said).toContain('6.8 GB')
      expect(said).not.toContain('sftp:')
      if (name === 'other') expect(said).toMatch(new RegExp(`^${OTHER[0]!.toUpperCase()}${OTHER.slice(1)}$`, 'm'))
      if (name === 'failed' && !line) expect(said).toContain('84 MB')
      // Red is for what went wrong; a drive that is away is none.
      expect(await pill(p).count()).toBe(name === 'failed' || name === 'late' ? 1 : 0)
      if (name === 'late') expect(await pill(p).locator('[data-words]').getAttribute('data-words')).toBe(LATE.replace(/\.$/, ''))
      expect(await page.locator('.error-row').count()).toBe(0)
      expect(await wide(p)).toBeLessThanOrEqual(0)
      for (const row of await page.locator('.settings-item:has(.button)').all()) {
        const [a, b] = [(await row.boundingBox())!, (await row.locator('.button').first().boundingBox())!]
        expect(b.height).toBeLessThanOrEqual(typeof size === 'string' && size === 'desktop' ? 32 : 44)
        expect(Math.abs(a.y + a.height / 2 - b.y - b.height / 2)).toBeLessThan(3)
      }
      if (line) {
        await page.locator('.settings-item.opens', { hasText: line }).tap()
        const over = p.locator('.settings-behind > .behind .settings-content')
        await over.getByText(expected).waitFor()
        await over.locator('.settings-item', { hasText: 'The last one' }).waitFor()
        await over.getByRole('button', { name: 'Back up now' }).waitFor()
      }
    }
    await p.context().close()
  }, 60_000)
}

test.skipIf(!ready)('a folder is chosen with a confirm, its key shown and put away with the app; back to the hub’s own takes no confirm', async () => {
  const { p, hub, page } = await open('desktop', STATES.never)
  await page.getByRole('radio', { name: /^Also in a folder/ }).click({ force: true })
  await page.locator('.backup-command').scrollIntoViewIfNeeded()
  await still(p, 'backup-choose-desktop')
  if (!behaviour) return void (await p.context().close())
  expect(hub.asked).toEqual([])
  await page.getByRole('button', { name: 'Use Dropbox' }).click()
  await page.getByText(KEY).waitFor()
  expect(hub.asked).toEqual([{ folder: found[0]!.path, confirmed: true }])
  await page.getByText('Making one now').first().waitFor()
  hub.now = { ...hub.now, ...STATES.normal, running: false }
  await page.getByText('6.8 GB').waitFor()
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) })
  await expect.poll(() => page.getByText(KEY).count()).toBe(0)
  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await page.getByText(KEY).waitFor()
  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await page.getByRole('textbox').fill(`${HOME}/other`)
  await page.getByRole('textbox').press('Enter')
  await expect.poll(() => hub.asked.at(-1)).toEqual({ folder: `${HOME}/other`, confirmed: true })
  await page.getByRole('radio', { name: /^On the hub’s computer/ }).click({ force: true })
  await expect.poll(() => hub.asked.at(-1)).toEqual({ choice: 'here' })
  await expect.poll(() => page.getByText(KEY).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`moved to a new computer, it is saved first, and then says what to do there: ${size}`, async () => {
  const { p, hub, page } = await open(size, STATES.normal), over = p.getByRole('dialog', { name: 'Move Vocorum' })
  const move = page.getByRole('button', { name: 'Move', exact: true })
  await move.scrollIntoViewIfNeeded()
  await still(p, `backup-move-${size}`)
  await move.click()
  await over.getByText('Saving in Dropbox').waitFor()
  expect(hub.asked).toEqual(['now'])
  expect(await over.locator('.command-line').count(), 'nothing to do before it is saved').toBe(0)
  // One that failed says why, and is made again there.
  hub.now = { ...hub.now, running: false, there: { ...STATES.normal.there, why: GONE } }
  await over.getByText(GONE).waitFor()
  expect(await pill(p).count(), 'said once').toBe(0)
  expect(await over.locator('.command-line').count()).toBe(0)
  await over.getByRole('button', { name: 'Retry' }).click()
  await over.getByText('Saving in Dropbox').waitFor()
  hub.now = { ...hub.now, running: false, there: { at: AT + 60_000, bytes: 6.8e9 } }
  await over.getByText('Saved in Dropbox').waitFor()
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  for (const system of ['Windows', 'Mac or Linux']) {
    await over.getByRole('radio', { name: system }).click({ force: true })
    const line = (await over.locator('.command-line code').textContent())!
    expect(line).toContain(system === 'Windows' ? 'install.ps1' : 'install.sh')
    expect(readme.split('\n')).toContain(line)
  }
  await over.getByText('It asks for the key of your backup.').waitFor()
  expect(await wide(p)).toBeLessThanOrEqual(0)
  await still(p, `backup-moved-${size}`)
  await over.getByRole('button', { name: 'Done' }).click()
  await over.waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('at the hub’s own computer, with no device that could confirm, a folder is chosen by one press; with one it asks', async () => {
  const { p, hub, page } = await open('desktop', { ...STATES.never, sits_there: true }, { confirms: 'nobody' })
  const sent: unknown[] = []
  let refuses = true
  await p.route('**/client/secrets/backup-key{,/*}', (r) => {
    sent.push([r.request().method(), r.request().url().split('backup-key')[1], r.request().postDataJSON()])
    if (refuses) { hub.now = { ...hub.now, sits_there: undefined }; return r.fulfill({ status: 403, json: { error: 'Confirm this on a device of yours that can' } }) }
    if (r.request().method() === 'PUT') hub.now = { ...hub.now, ...STATES.unkept, there: undefined, running: true }
    return r.fulfill({ json: { value: KEY, ...(r.request().method() === 'PUT' && hub.now) } })
  })
  await page.getByRole('radio', { name: /^Also in a folder/ }).click({ force: true })
  const use = page.getByRole('button', { name: 'Use Dropbox' })
  // A phone was added a moment ago, and this page has not heard of it.
  await use.click()
  await p.getByText('None of your devices can confirm this yet').waitFor()
  expect(await use.count()).toBe(0)
  refuses = false
  hub.now = { ...hub.now, sits_there: true }
  await page.getByRole('radio', { name: /^Also in a folder/ }).click({ force: true })
  await page.getByRole('radio', { name: /^On the hub’s computer/ }).click({ force: true })
  await page.getByRole('radio', { name: /^Also in a folder/ }).click({ force: true })
  await use.click()
  await page.getByText(KEY).waitFor()
  expect(sent.at(-1)).toEqual(['PUT', '', { folder: found[0]!.path }])
  await still(p, 'backup-there-desktop')
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('moved where only a phone can confirm: chosen there, it goes on here by itself', async () => {
  const { p, hub, page } = await open('desktop', STATES.never, { confirms: false }), over = p.getByRole('dialog', { name: 'Move Vocorum' })
  await page.getByRole('button', { name: 'Move', exact: true }).click()
  await page.getByRole('button', { name: /^Choose on/ }).waitFor()
  hub.now = { ...hub.now, ...STATES.normal, there: undefined, running: true }
  await over.getByText('Saving in Dropbox').waitFor()
  hub.now = { ...hub.now, ...STATES.normal, running: false }
  await over.getByText('Saved in Dropbox').waitFor()
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`moved without a folder, one is chosen first, and its key stands with what to do there: ${size}`, async () => {
  const { p, hub, page } = await open(size, STATES.never), over = p.getByRole('dialog', { name: 'Move Vocorum' })
  await page.getByRole('button', { name: 'Move', exact: true }).click()
  const use = page.getByRole('button', { name: 'Use Dropbox' })
  await use.waitFor()
  expect(await page.getByRole('radio', { name: /^Also in a folder/ }).isChecked()).toBe(true)
  await expect.poll(() => use.evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); return top > 0 && bottom < innerHeight })).toBe(true)
  await still(p, `backup-move-where-${size}`)
  expect([hub.asked, await over.count()]).toEqual([[], 0])
  await use.click()
  await over.getByText(/^Saving in/).waitFor()
  hub.now = { ...hub.now, running: false, name: 'Dropbox', there: { at: AT, bytes: 6.8e9 } }
  await over.getByText('Saved in Dropbox').waitFor()
  await over.getByText(KEY).waitFor()
  await still(p, `backup-moved-key-${size}`)
  await p.context().close()
}, 60_000)

// (A computer's browser that saves it: tests/save-key.test.ts. Here it is on the hub's own, where the key would be lost with the hub.)
for (const [size, way] of [['desktop', 'write'], ['phone', 'save'], ['phone', 'write']] as const) test.skipIf(!ready)(`its key waits to be kept until he says so: ${size}, ${way}`, async () => {
  const { p, hub, page } = await open(size, STATES.unkept, { away: way === 'save' }), given = () => p.evaluate(() => (window as unknown as { given: string[] }).given)
  await p.evaluate((has) => {
    const given: string[] = []
    Object.assign(window, { given, PasswordCredential: has ? class { constructor(public data: { password: string }) {} } : undefined })
    Object.assign(navigator.credentials, { store: async (asked: { data: { password: string } }) => void given.push(asked.data.password) })
    // Its sheet lies over the app, which is put away meanwhile.
    Object.defineProperty(navigator, 'share', { configurable: true, value: has ? async ({ text }: { text: string }) => { given.push(text); Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); Object.defineProperty(document, 'hidden', { value: false, configurable: true }) } : undefined })
  }, way === 'save' || size === 'desktop')
  const row = page.locator('.settings-item', { hasText: 'Its key' }), at = size === 'phone' ? p.locator('.settings-behind > .behind .settings-content') : row
  if (size === 'phone') await row.tap()
  const press = (name: string) => at.getByRole('button', { name, exact: true }).click()
  await press('Show')
  await at.getByText(KEY).waitFor()
  await still(p, `backup-key-${way}-${size}`)
  if (way === 'save') {
    await press('Save it')
    // Whether it was, the app cannot know: it is asked, and no more is offered.
    await at.getByRole('button', { name: 'It is saved' }).waitFor()
    expect((await given())[0]).toContain(KEY)
    expect(hub.asked).not.toContain('kept')
    await still(p, `backup-key-saved-${size}`)
    await press('It is saved')
  } else {
    expect(await at.getByRole('button', { name: 'Save it' }).count()).toBe(0)
    await press('I wrote it down')
  }
  await expect.poll(() => hub.asked.at(-1)).toBe('kept')
  await expect.poll(() => row.innerText()).toContain('Keep it somewhere else.')
  await expect.poll(() => row.getByRole('button', { name: 'Show' }).count()).toBe(1)
  expect(await p.getByText(KEY).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!ready)(`another computer an agent made ready stands there to be chosen, above the drives, and goes once it was: ${size}`, async () => {
  const offer = { name: 'loft', path: 'sftp:sam@loft:/srv/backups/of-sam/vocorum-nightly' }
  const { p, hub, page } = await open(size, { ...STATES.never, here: good, found: [offer, ...found] }, { machine: true })
  const use = page.getByRole('button', { name: /^Use/ }), row = page.locator('.settings-item', { hasText: 'Loft PC' })
  await row.waitFor()
  await still(p, `backup-offered-${size}`)
  if (!behaviour) return void (await p.context().close())
  // Nothing is chosen by its standing there, and the drives come only when he wants a folder.
  expect(await page.getByRole('radio', { name: /^On the hub’s computer/ }).isChecked()).toBe(true)
  expect(await use.count()).toBe(1)
  expect((await row.innerText()).trim()).toMatch(/^Loft PC\s*Suggested by an agent: sam@loft:\/srv\/backups\/of-sam\/vocorum-nightly\s*Use$/)
  expect(await wide(p)).toBeLessThanOrEqual(0)
  await page.getByRole('radio', { name: /^Also in a folder/ }).click({ force: true })
  await expect.poll(() => use.evaluateAll((all) => all.map((el) => el.getAttribute('aria-label') ?? ''))).toEqual(['Use Loft PC', 'Use Dropbox', 'Use attic', ...(size === 'phone' ? [] : [''])])
  if (size === 'phone') await page.getByRole('button', { name: 'Another folder' }).waitFor()
  expect(hub.asked).toEqual([])
  hub.now = { ...hub.now, found }
  await use.first().click()
  await page.getByText(KEY).waitFor()
  expect(hub.asked).toEqual([{ folder: offer.path, confirmed: true }])
  expect([await use.count(), await page.getByText('Loft PC').count()]).toEqual([0, 1])
  await still(p, `backup-offered-key-${size}`)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the page waits for no drive: what is found later comes in by itself', async () => {
  const { p, hub, page } = await open('desktop', { choice: 'here', here: good, found: [], looking: true })
  await page.getByText('84 MB').waitFor()
  await page.getByRole('radio', { name: /^Also in a folder/ }).click({ force: true })
  await page.getByRole('textbox').waitFor()
  expect(await page.getByRole('button', { name: 'Use Dropbox' }).count()).toBe(0)
  hub.now = { ...hub.now, found, looking: false }
  await page.getByRole('button', { name: 'Use Dropbox' }).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('another computer goes by the hub’s name for it, else by its own in SSH; how it is chosen is said where a folder is', async () => {
  const { p, hub, page } = await open('phone', STATES.other, { machine: true })
  const label = page.locator('.settings-item').nth(1).locator('.settings-label')
  const named = async (folder: string) => {
    hub.now = { ...hub.now, folder }
    await p.evaluate(() => { location.hash = '#/settings/devices' })
    await page.getByRole('radiogroup', { name: 'Every night' }).waitFor({ state: 'detached' })
    await p.evaluate(() => { location.hash = '#/settings/backup' })
    return expect.poll(() => label.innerText())
  }
  await (await named('sftp://sam@attic:2222/backups')).toBe('Attic')
  await (await named('sftp:203.0.113.7:/backups')).toBe('203.0.113.7')
  await (await named('sftp:sam@attic.example.com:/backups')).toBe('attic.example.com')
  await (await named('sftp:sam@loft.example.com:/backups')).toBe('Loft PC')
  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await page.getByRole('button', { name: 'Another folder' }).tap()
  const over = p.locator('.settings-behind > .behind')
  await over.getByText('vocorum backup --nightly sftp:attic:/folder').waitFor()
  await over.getByRole('textbox', { name: /^Full path/ }).waitFor()
  expect(await wide(p)).toBeLessThanOrEqual(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('one that failed is made again from the pill, which goes once it worked; put away, the row still says why', async () => {
  const { p, hub, page } = await open('phone', STATES.failed)
  await pill(p).getByRole('button', { name: 'Retry' }).click()
  await page.getByText('Making one now').waitFor()
  expect(hub.asked).toEqual(['now'])
  hub.now = { ...hub.now, running: false }
  await page.getByText(inShort(FULL)).waitFor()
  await pill(p).click({ position: { x: 20, y: 8 } })
  await expect.poll(() => pill(p).count()).toBe(0)
  expect(await page.innerText()).toContain(inShort(FULL))
  hub.now = { ...hub.now, here: good }
  await p.evaluate(() => { location.hash = '#/settings/devices' })
  await p.evaluate(() => { location.hash = '#/settings/backup' })
  await expect.poll(() => page.innerText()).not.toContain(inShort(FULL))
  expect(await pill(p).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const size of ['phone', { width: 820, height: 1180 }, 'desktop'] as const) test.skipIf(!behaviour)(`a second tap on a choice hits that choice again, never "Off": ${typeof size === 'string' ? size : 'tablet'}`, async () => {
  const { p, hub, page } = await open(size, STATES.normal)
  // The hub answers at once. What the folder had goes then: where its backup is, and its key.
  const here = page.locator('.settings-radio', { hasText: 'On the hub’s computer' }), at = (await here.boundingBox())!, x = at.x + at.width / 2, y = at.y + at.height / 2
  const press = () => (size === 'phone' ? p.touchscreen.tap(x, y) : p.mouse.click(x, y))
  await press()
  await expect.poll(() => page.getByRole('button', { name: 'Change', exact: true }).count()).toBe(0)
  await press()
  await p.waitForTimeout(500)
  expect(hub.asked).toEqual([{ choice: 'here' }])
  expect(await page.getByRole('radio', { name: /^On the hub’s computer/ }).isChecked()).toBe(true)
  expect((await here.boundingBox())!.y).toBeCloseTo(at.y, 0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the choices have their place before the hub has answered, and where it cannot be asked: a second tap on Retry hits none of them', async () => {
  const p = await f.page('phone', { theme: 'dark' }), page = p.locator('.settings-content').first(), group = page.locator('.settings-group').first()
  let answers = (_how: 'fails' | 'says') => {}, asked = 0
  const next = () => new Promise<'fails' | 'says'>((done) => { answers = done })
  let how = next()
  await p.route(ROUTE, async (r) => {
    if (r.request().method() !== 'GET') { asked++; return r.fulfill({ json: {} }) }
    const answer = await how
    how = next()
    return answer === 'fails' ? r.fulfill({ status: 500, json: { error: 'It is busy.' } }) : r.fulfill({ json: { running: false, looking: false, found, ...STATES.normal } })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.evaluate(() => { location.hash = '#/settings/backup' })
  await group.locator('.outlines').waitFor()
  const high = () => group.evaluate((el) => Math.round(el.getBoundingClientRect().height)), stood = await high()
  answers('fails')
  const retry = page.getByRole('button', { name: 'Retry' })
  await retry.waitFor()
  expect(await high()).toBe(stood)
  expect(await group.getByRole('radio').evaluateAll((all) => all.map((el) => (el as HTMLInputElement).disabled))).toEqual([true, true, true])
  const at = (await retry.boundingBox())!, x = at.x + at.width / 2, y = at.y + at.height / 2
  await p.touchscreen.tap(x, y)
  answers('says')
  await page.getByText('84 MB').waitFor()
  await p.touchscreen.tap(x, y)
  await p.waitForTimeout(300)
  expect([await high(), asked]).toEqual([stood, 0])
  expect(await group.getByRole('radio', { name: /^Also in a folder/ }).isChecked()).toBe(true)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a device that cannot confirm asks the one that can', async () => {
  const { p, page } = await open('desktop', STATES.normal, { confirms: false })
  await page.getByRole('button', { name: /^Show or change on Sam/ }).waitFor()
  expect(await page.getByRole('button', { name: 'Show', exact: true }).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`Machines says it only when it failed, with the way to its page: ${size}`, async () => {
  const p = await f.page(size, { theme: 'dark' })
  let now: Partial<BackupView> = STATES.failed
  await p.route(ROUTE, (r) => r.fulfill({ json: { running: false, looking: false, found, ...now } }))
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 2, waiting: 0, failed: 0 }], sessions: [] } }))
  const machines = async () => {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
    await p.locator('.machines-button').first().click()
    await p.locator('.machines-panel .db-machine').first().waitFor()
  }
  await machines()
  const line = p.locator('.machines-panel .db-copy')
  await line.waitFor()
  await p.waitForTimeout(600)
  await still(p, `backup-machines-${size}`)
  if (behaviour) {
    expect((await line.innerText()).replace(/\s+/g, ' ').trim()).toBe(`The last backup failed. ${FULL} Open`)
    expect(await wide(p)).toBeLessThanOrEqual(0)
    await line.getByRole('button', { name: 'Open Settings, Backup' }).click()
    await p.locator('.settings-layer').getByText(size === 'phone' ? inShort(FULL) : FULL).waitFor()
    now = STATES.late
    await p.reload()
    await machines()
    await line.waitFor()
    expect((await line.innerText()).replace(/\s+/g, ' ').trim()).toBe(`${LATE} ${GONE} Open`)
    for (now of [STATES.normal, STATES.away, STATES.off]) {
      const read = p.waitForResponse('**/client/backup')
      await p.reload()
      await machines()
      await read
      await p.waitForTimeout(200)
      expect(await line.count()).toBe(0)
    }
  }
  await p.context().close()
}, 90_000)

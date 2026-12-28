// The recording switch in settings (docs/telemetry.md), for the hub's owner: Privacy has "Record how
// I use the app", off until he turns it on, which sets it on his hub and follows a change made from
// another of his devices; "Erase what was recorded" asks first, then erases what the hub kept.
// Someone else, or an owner on a hub without the feature, sees none of it.
// FOLD_SHOTS takes it in both themes, desktop and phone.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, still, stills, type Fold } from './fold-kit.ts'
import { rewriteState, wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LABEL = 'Record how I use the app'

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`tablet server privacy follows the shared choice through rotation, ${theme}`, async () => {
  const p = await f.page({ width: 834, height: 1194 }, { theme }, { touch: true, ios: true })
  try {
    let visible = true
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      state.privacy = { show_presence: visible, show_activity: true }
      await r.fulfill({ response, json: state })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').tap()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).tap()
    await p.locator('.settings-nav-item', { hasText: /^Privacy Settings$/ }).tap()
    const activity = p.getByRole('switch', { name: 'Show where I am' })
    await activity.waitFor()
    for (const [width, height] of [[1194,834],[834,1194]] as const) {
      await p.setViewportSize({ width, height })
      visible = !visible
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
      await expect.poll(() => activity.isEnabled()).toBe(visible)
      expect(await activity.getAttribute('aria-checked')).toBe('true')
      if (stage) await p.screenshot({ path: `${shots}/${stage}-privacy-${width}-${theme}.png`, animations: 'disabled' })
    }
  } finally { await p.context().close() }
})
for (const size of ['desktop','phone'] as const) for (const theme of ['vocorum','dark'] as const) {
  test.skipIf(!ready)(`a pending choice survives remote changes, ${size} ${theme}`, async () => {
    const { p, layer } = await privacy({ size, theme })
    const gate = Promise.withResolvers<void>()
    const fail = Promise.withResolvers<void>()
    const guild = f.demo.website.guildId
    try {
      let privacyWrites = 0
      await p.route('**/client/me', async r => {
        privacyWrites++
        await gate.promise
        await r.fulfill({ status: 409, json: { error: 'Choice not saved' } })
      })
      const status = layer.getByRole('switch', { name: 'Show my status' })
      const activity = layer.getByRole('switch', { name: 'Show where I am' })
      await activity.click()
      await expect.poll(() => privacyWrites).toBe(1)
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const state = await response.json()
        state.privacy = { show_presence: false, show_activity: true }
        await r.fulfill({ response, json: state })
      })
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
      await expect.poll(() => status.getAttribute('aria-checked')).toBe('false')
      if (stage) await p.screenshot({ path: `${shots}/${stage}-privacy-${size}-${theme}.png`, animations: 'disabled' })
      expect.soft(await activity.getAttribute('aria-checked')).toBe('false')
      gate.resolve()
      await layer.getByText('Choice not saved').waitFor()
      expect(await status.getAttribute('aria-checked')).toBe('false')
      expect(await activity.getAttribute('aria-checked')).toBe('true')
      if (size === 'phone') await layer.locator('.settings-phone-head').getByRole('button', { name: 'Back' }).tap()
      await layer.locator('.settings-nav-item, .settings-phone-row', { hasText: /^Notifications$/ }).first().click()
      const radios = layer.getByRole('radiogroup', { name: 'Server default' })
      const change = (level: string) => f.hub.events.send('NOTIFICATION_SETTINGS_UPDATE', { scope_id: guild, level, muted_until: null })
      change('mentions')
      await expect.poll(() => radios.getByRole('radio', { name: /Only @mentions/ }).isChecked()).toBe(true)
      await p.route('**/client/notifications/*', async r => {
        await fail.promise
        await r.fulfill({ status: 409, json: { error: 'Notification not saved' } })
      })
      const sending = p.waitForRequest('**/client/notifications/*')
      await radios.getByText('Nothing', { exact: true }).click()
      await sending
      change('all')
      await f.hub.events.flush()
      await expect.poll(() => radios.getByRole('radio', { name: /All Messages/ }).isChecked()).toBe(true)
      fail.resolve()
      await layer.getByText('Notification not saved').waitFor()
      if (stage) await p.screenshot({ path: `${shots}/${stage}-notifications-${size}-${theme}.png`, animations: 'disabled' })
      expect(await radios.getByRole('radio', { name: /All Messages/ }).isChecked()).toBe(true)
    } finally { gate.resolve(); fail.resolve(); await p.context().close() }
  })
}
type State = { hub_owner?: boolean; features?: string[] }
/** The Privacy page of user settings. `as`: the hub's state as this page is to be told it. */
async function privacy({ size = 'desktop', theme = 'vocorum', as, ios = false }: { size?: 'desktop' | 'phone'; theme?: 'vocorum' | 'dark'; as?: (state: State) => State; ios?: boolean } = {}) {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { ios })
  if (as) await rewriteState(p, as)
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Privacy$/ }).tap()
  } else {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User Settings' }).click()
    await p.getByRole('button', { name: 'Privacy', exact: true }).first().click()
  }
  const layer = p.locator('.settings-layer')
  await layer.getByRole('switch', { name: 'Show my status' }).waitFor()
  return { p, layer }
}
for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`Presence gates activity without losing its preference, ${size} ${theme}`, async () => {
    const { p, layer } = await privacy({ theme, size })
    try {
      const status = layer.getByRole('switch', { name: 'Show my status' })
      const activity = layer.getByRole('switch', { name: 'Show where I am' })
      await activity.click()
      await expect.poll(() => activity.getAttribute('aria-checked')).toBe('false')
      await status.click()
      await expect.poll(() => activity.isDisabled()).toBe(true)
      await status.click()
      await expect.poll(() => activity.isDisabled()).toBe(false)
      expect(await activity.getAttribute('aria-checked')).toBe('false')
      await activity.click()
      await expect.poll(() => activity.getAttribute('aria-checked')).toBe('true')
    } finally { await p.context().close() }
  })
}
// What the page asked the hub's recording routes to change, as "METHOD path body" (its reads, the
// felt-wrong marks it lists, are not changes).
function asked(p: Page) {
  const calls: string[] = []
  p.on('request', (r) => {
    const at = new URL(r.url()).pathname
    if (at.startsWith('/client/telemetry') && r.method() !== 'POST' && r.method() !== 'GET') calls.push(`${r.method()} ${at} ${r.postData() ?? ''}`.trim())
  })
  return calls
}
const kept = () => path.join(f.hub.telemetry.dir, 'a-device', '2026-01-01.jsonl')

test.skipIf(!behaviour)('Privacy: the switch shows the hub setting, sets it on his hub, and follows a change made elsewhere', async () => {
  await f.hub.telemetry.set(false)
  const { p, layer } = await privacy()
  const calls = asked(p)
  const sw = layer.getByRole('switch', { name: LABEL })
  expect(await sw.getAttribute('aria-checked')).toBe('false')
  // Where it stays, and what it never records.
  const row = layer.locator('.settings-item', { has: p.getByRole('switch', { name: LABEL }) })
  expect(await row.locator('.settings-label').innerText()).toBe(LABEL)
  expect(await row.locator('.settings-item-note').innerText()).toBe('Taps and scrolls, on your hub. Never text.')
  await sw.click()
  await expect.poll(() => f.hub.telemetry.enabled).toBe(true)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('true')
  expect(calls).toEqual(['PUT /client/telemetry/setting {"on":true}'])
  // This page records from then on.
  await expect.poll(() => p.evaluate(() => document.documentElement.dataset['recording'] ?? null)).toBe('on')
  // Turned off, then on again, from another of his devices: the row follows without a reload.
  await f.hub.telemetry.set(false)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('false')
  await f.hub.telemetry.set(true)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('true')
  await sw.click()
  await expect.poll(() => f.hub.telemetry.enabled).toBe(false)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('false')
  expect(calls).toEqual(['PUT /client/telemetry/setting {"on":true}', 'PUT /client/telemetry/setting {"on":false}'])
  await p.context().close()
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`Show touches: opt-in for one page, follows a press without blocking it and clears when recording stops (${size === 'phone' ? 'iOS app' : size})`, async () => {
  await f.hub.telemetry.set(true)
  const { p, layer } = await privacy({ size, ios: size === 'phone' })
  const calls = asked(p)
  const toggle = layer.getByRole('switch', { name: 'Show touches' })
  const overlay = p.locator('.touch-display')
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  expect(await overlay.count()).toBe(0)
  await toggle.click()
  await overlay.waitFor({ state: 'attached' })
  const input = await p.evaluate(() => {
    const x = 90, y = 90
    const target = document.elementFromPoint(x, y)!
    const opt = { bubbles: true, pointerType: 'pen', pointerId: 5, clientX: x, clientY: y }
    target.dispatchEvent(new PointerEvent('pointerdown', opt))
    target.dispatchEvent(new PointerEvent('pointermove', { ...opt, clientX: x + 10 }))
    const dot = document.querySelector('.touch-display div')!.getBoundingClientRect()
    const hit = document.elementFromPoint(x + 10, y)
    const strip = document.querySelector('.touch-display canvas')
    target.dispatchEvent(new PointerEvent('pointercancel', opt))
    return { centre: [dot.x + dot.width / 2, dot.y + dot.height / 2], intercepted: !!hit?.closest('.touch-display'), timing: !!strip }
  })
  expect(input).toEqual({ centre: [100, 90], intercepted: false, timing: true })
  await expect.poll(() => overlay.locator('*').count()).toBe(0)
  expect(calls).toEqual([])
  await f.hub.telemetry.set(false)
  await overlay.waitFor({ state: 'detached' })
  await f.hub.telemetry.set(true)
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
  await toggle.click()
  await overlay.waitFor({ state: 'attached' })
  await p.reload()
  await p.locator('html[data-recording="on"]').waitFor({ state: 'attached' })
  expect(await overlay.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the hub refusing the change is said under the row, and the switch stays as the hub has it', async () => {
  await f.hub.telemetry.set(false)
  const { p, layer } = await privacy()
  await p.route('**/client/telemetry/setting', (r) => r.fulfill({ status: 500, json: { error: 'The hub could not save it' } }))
  const sw = layer.getByRole('switch', { name: LABEL })
  await sw.click()
  await layer.getByRole('alert').filter({ hasText: 'The setting was not changed.' }).waitFor()
  expect(await sw.getAttribute('aria-checked')).toBe('false')
  expect(f.hub.telemetry.enabled).toBe(false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Erase what was recorded asks first: Cancel keeps it, Erase removes it from the hub and says so', async () => {
  await f.hub.telemetry.set(false)
  fs.mkdirSync(path.dirname(kept()), { recursive: true })
  fs.writeFileSync(kept(), '{}\n')
  const { p, layer } = await privacy()
  const calls = asked(p)
  const erase = layer.getByRole('button', { name: 'Erase', exact: true })
  expect(await erase.getAttribute('class')).toContain('soft-danger')
  await erase.click()
  const ask = p.getByRole('alertdialog', { name: 'Erase' })
  expect(await ask.locator('.sheet-titles').innerText()).toBe('Erase everything recorded so far?\nThis can’t be undone.')
  await p.keyboard.press('Escape')
  await expect.poll(() => ask.count()).toBe(0)
  expect(fs.existsSync(kept())).toBe(true)
  expect(calls).toEqual([])
  await erase.click()
  await ask.getByRole('button', { name: 'Erase', exact: true }).click()
  await layer.getByRole('status').filter({ hasText: 'What was recorded is erased.' }).waitFor()
  expect(calls).toEqual(['DELETE /client/telemetry'])
  expect(fs.existsSync(f.hub.telemetry.dir)).toBe(false)
  // The question is gone and the row is back.
  expect(await ask.count()).toBe(0)
  expect(await erase.count()).toBe(1)
  await p.context().close()
}, 60_000)

// Either form can become the other by one word (web/src/Sheet.tsx ANSWERS), and this with it.
for (const [size, form] of [['phone', 'button'], ['desktop', 'row']] as const) test.skipIf(!behaviour)(`${size}: what a question does is a ${form}, ${form === 'row' ? 'its sign and its words red on no ground' : 'red over the whole width'}`, async () => {
  await f.hub.telemetry.set(false)
  const { p, layer } = await privacy({ size })
  try {
    await layer.getByRole('button', { name: 'Erase', exact: true }).click()
    const act = p.getByRole('alertdialog').getByRole('button', { name: 'Erase', exact: true })
    await act.waitFor()
    if (size === 'desktop') await p.mouse.move(2, 2)
    expect(await act.evaluate((el) => {
      const probe = document.body.appendChild(document.createElement('i')), is = (value: string) => { probe.style.color = `var(${value})`; return getComputedStyle(probe).color }
      const [fill, red] = [is('--danger-fill'), is('--danger-text')], own = getComputedStyle(el), at = el.getBoundingClientRect(), sign = el.querySelector('svg')
      probe.remove()
      return { ground: own.backgroundColor === fill ? 'red' : own.backgroundColor, words: own.color === red ? 'red' : own.color, sign: sign && [getComputedStyle(sign).color === red, sign.getBoundingClientRect().left - at.left < 20], whole: el.closest('.sheet')!.clientWidth - at.width <= 40 }
    })).toEqual(form === 'button' ? { ground: 'red', words: 'rgb(255, 255, 255)', sign: null, whole: true } : { ground: 'rgba(0, 0, 0, 0)', words: 'red', sign: [true, true], whole: true })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('his search finds it under Privacy; someone else, or a hub without it, sees no row and no such search word', async () => {
  const owner = await privacy()
  const found = async (layer: typeof owner.layer) => {
    await layer.getByRole('searchbox', { name: 'Search settings' }).fill('record')
    return layer.locator('.settings-nav-item').allTextContents()
  }
  expect(await found(owner.layer)).toEqual(['Privacy'])
  await owner.p.context().close()
  for (const as of [(s: State) => ({ ...s, hub_owner: false }), (s: State) => ({ ...s, features: (s.features ?? []).filter((x) => x !== 'telemetry') })]) {
    const { p, layer } = await privacy({ as })
    expect(await layer.getByRole('switch', { name: LABEL }).count()).toBe(0)
    expect(await layer.getByRole('switch', { name: 'Show touches' }).count()).toBe(0)
    expect(await layer.getByRole('button', { name: 'Erase', exact: true }).count()).toBe(0)
    expect(await layer.getByText('How you use the app').count()).toBe(0)
    expect(await found(layer)).toEqual([])
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('Privacy: the felt-wrong marks that could not be read say so, and are read again', async () => {
  await f.hub.telemetry.set(true)
  const { p, layer } = await privacy({ size: 'phone' })
  await layer.getByRole('switch', { name: LABEL }).waitFor()
  // None yet: nothing is said.
  expect(await layer.getByText('Felt wrong', { exact: true }).count()).toBe(0)
  let answer: { status: number; json: unknown } = { status: 500, json: { error: 'No.' } }
  await p.route('**/client/telemetry/felt', (r) => r.fulfill(answer))
  await layer.getByRole('switch', { name: LABEL }).tap()
  await layer.getByText('Felt wrong', { exact: true }).waitFor({ state: 'detached' })
  await layer.getByRole('switch', { name: LABEL }).tap()
  const note = layer.getByRole('alert').filter({ hasText: "Couldn't load the marks." })
  await note.scrollIntoViewIfNeeded()
  if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${shots}/after-felt-unread.png`, animations: 'disabled' })
  const at = Date.now()
  answer = { status: 200, json: { marks: [{ device: 'phone', name: 'A phone', app: '0.2.92', at, sent: at, session: 's', size: [390, 844], dropped: 0, felt: 'wrong', events: [{ k: 'scroll', at: at - 900, ms: 48, c: 3 }] }] } }
  await note.getByRole('button', { name: 'Retry' }).tap()
  await layer.getByText('scroll: 48 ms to the first change, 3 frames lost').waitFor()
  if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${shots}/after-felt-marks.png`, animations: 'disabled' })
  await p.context().close()
  await f.hub.telemetry.set(false)
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`Privacy: a change the hub refused is the red pill, read whole, ${size}`, async () => {
  await f.hub.telemetry.set(true)
  const { p, layer } = await privacy({ size })
  const why = 'The recording could not be erased because the disk of the hub is full. Make room on it and try again.'
  await p.route('**/client/telemetry', (r) => r.request().method() === 'DELETE' ? r.fulfill({ status: 507, json: { message: why } }) : r.fallback())
  await layer.getByRole('button', { name: 'Erase', exact: true }).click()
  await p.getByRole('alertdialog', { name: 'Erase' }).getByRole('button', { name: 'Erase' }).click()
  await layer.getByRole('alert').filter({ hasText: why }).waitFor()
  const note = layer.locator('.error-pill')
  await note.waitFor()
  if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${shots}/after-refused-${size}.png`, animations: 'disabled' })
  expect(await note.locator('[data-words]').getAttribute('data-words')).toContain(why)
  expect(await note.locator('span').first().evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight > 20)).toBe(true)
  await p.context().close()
  await f.hub.telemetry.set(false)
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the recording switch and its erase question, ${size}, ${theme} theme`, async () => {
      await f.hub.telemetry.set(true)
      const { p, layer } = await privacy({ size, theme })
      const name = size === 'desktop' ? `telemetry-${theme}` : `telemetry-phone-${theme}`
      const erase = layer.getByRole('button', { name: 'Erase', exact: true })
      await erase.scrollIntoViewIfNeeded()
      await expect.poll(() => layer.getByRole('switch', { name: LABEL }).getAttribute('aria-checked')).toBe('true')
      await still(p, name)
      await erase.click()
      await p.getByRole('alertdialog', { name: 'Erase' }).waitFor()
      await still(p, `${name}-erase`)
      await p.context().close()
      await f.hub.telemetry.set(false)
    }, 90_000)

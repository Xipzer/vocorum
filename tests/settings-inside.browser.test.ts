// Colour on the pages of Settings, only where it says something: what a device is and whether it is in use, how the last backup
// and the checks stand, what waits behind a row of the list, and the one catch of a page. The hub's answers are made up.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const HOUR = 3_600_000, DAY = 24 * HOUR
type Size = 'desktop' | 'phone'
const device = (name: string, platform: string | null, online: boolean, current = false) => ({ id: name, name, created_at: Date.now() - DAY, last_seen_at: Date.now() - HOUR, current, online, push: true, kind: platform ? 'app' : 'web', ...(platform && { app: { version: '0.2.9', build: null, platform, at: Date.now() } }) })

type State = Parameters<Parameters<typeof rewriteState>[1]>[0]

/** Settings as he opens it, its list in sight, and the way to a page and back. */
async function settings(p: Page, size: Size, more: (s: State) => object = () => ({})) {
  const press = (at: Locator) => (size === 'phone' ? at.tap() : at.click())
  await rewriteState(p, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'setup-health', 'backup', 'project-registration'])], general_agent: { channel_id: f.demo.website.id, machine: 'workstation' }, ...more(s) }))
  const open = async () => {
    await f.go(p, size === 'phone' ? '#/channels' : `#/c/${f.demo.website.id}`)
    if (size === 'phone') { await p.locator('.user-panel-me').tap(); await p.locator('.profile-dock button').first().tap() }
    else { await p.getByRole('button', { name: 'Settings', exact: true }).click(); await p.getByRole('button', { name: 'User settings' }).click() }
    await p.locator('.settings-phone-row, .settings-nav-item').first().waitFor()
  }
  await open()
  const row = (name: string) => p.locator('.settings-phone-row, .settings-nav-item').filter({ hasText: new RegExp(`^${name}$`) })
  return {
    open, row, page: p.locator(size === 'phone' ? '.settings-push.page .settings-content' : '.settings-content'),
    to: (name: string) => press(row(name)),
    back: async () => { if (size === 'phone') { await p.locator('.settings-push.page .settings-phone-head button').first().tap(); await p.locator('.settings-push.page').waitFor({ state: 'detached' }) } },
  }
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a device is shown as what it is, with a dot while it is in use`, async () => {
  const p = await f.page(size)
  try {
    await p.route('**/client/devices', (r) => r.fulfill({ json: { devices: [device('Sam’s iPhone', 'ios', true, true), device('Studio', 'macos', true), device('Attic', 'windows', false), device('Kitchen iPad', 'ios', false)] } }))
    const s = await settings(p, size), white = await s.row('Devices').locator('svg').first().evaluate((el) => getComputedStyle(el).color)
    await s.to('Devices')
    await s.page.locator('.settings-device').nth(3).waitFor()
    const seen = await s.page.locator('.settings-device').evaluateAll((all) => all.map((el) => {
      const sign = el.querySelector('svg')!, dot = el.querySelector('.presence.online')?.getBoundingClientRect(), of = sign.getBoundingClientRect()
      return { is: sign.querySelector('path')!.getAttribute('d'), says: el.getAttribute('aria-label'), dot: Boolean(dot), cut: getComputedStyle(sign).maskImage !== 'none', corner: dot ? [of.right - dot.right, of.bottom - dot.bottom] : null }
    }))
    expect(seen.map((d) => d.says)).toEqual(['Online', 'Online', 'Offline', 'Offline'])
    expect(seen.map((d) => d.dot)).toEqual([true, true, false, false])
    // As at a face: at the lower corner, and cut out of the sign only where it stands.
    expect(seen.map((d) => d.cut)).toEqual([true, true, false, false])
    expect(seen.flatMap((d) => d.corner ?? [])).toEqual([0, 0, 0, 0])
    const [phone, mac, pc, pad] = seen.map((d) => d.is)
    expect(mac).toBe(pc)
    expect(new Set([phone, mac, pad]).size).toBe(3)
    // White, as the signs of the list. Updates has the same ones, and says nothing of who is in use.
    const signs = () => s.page.locator('.device-sign').evaluateAll((all) => all.map((el) => [el.querySelector('path')!.getAttribute('d'), getComputedStyle(el).color]))
    const here = await signs()
    expect(here.map(([, colour]) => colour)).toEqual(Array(4).fill(white))
    await s.back()
    await s.to('Updates')
    await s.page.locator('.updates-page .device-sign').nth(3).waitFor()
    expect(await signs()).toEqual(here)
    expect(await s.page.locator('.presence').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the last backup begins with how it stands: fine for two days, then to be looked at, and nothing while there is none', async () => {
  const p = await f.page('phone')
  try {
    let there: object | undefined
    await p.route(/\/client\/backup(\?places)?$/, (r) => r.fulfill({ json: { choice: 'folder', folder: '/media/attic', name: 'Attic', running: false, looking: false, found: [], here: { at: Date.now() - HOUR, bytes: 84e6 }, there } }))
    const s = await settings(p, 'phone'), place = s.page.locator('.settings-item', { hasText: 'Attic' })
    for (const [what, went, sign] of [
      ['none yet', undefined, null],
      ['last night’s', { at: Date.now() - 9 * HOUR, bytes: 6e9 }, 'state-sign ok'],
      ['nearly two days old', { at: Date.now() - 2 * DAY + HOUR, bytes: 6e9 }, 'state-sign ok'],
      ['older', { at: Date.now() - 2 * DAY - HOUR, bytes: 6e9 }, 'state-sign warn'],
      ['its drive was not there last night', { at: Date.now() - DAY, bytes: 6e9, away: true, why: 'The folder was not there.' }, 'state-sign ok'],
      ['the last try failed', { at: Date.now() - DAY, bytes: 6e9, why: 'The disk is full.' }, 'state-sign warn'],
    ] as const) {
      there = went
      await s.to('Backup')
      await place.waitFor()
      await expect.poll(() => place.locator('.state-sign').evaluateAll((all) => all.map((el) => el.getAttribute('class'))), { message: what }).toEqual(sign ? [sign] : [])
      // Its words, and those of the rows that have no sign, begin where those of a row with one do.
      const starts = await s.page.locator('.settings-item .settings-label').evaluateAll((all) => [...new Set(all.slice(0, 3).map((el) => el.getBoundingClientRect().left))])
      expect(starts, what).toHaveLength(1)
      await s.back()
    }
  } finally { await p.context().close() }
}, 60_000)

const check = (id: string, state: 'done' | 'todo' | 'problem', more: object = {}) => ({ id, group: 'hub', state, title: `Made-up ${id}`, line: 'A line.', ...more })
const FINE = [check('a', 'done'), check('b', 'done')], OPEN = [...FINE, check('c', 'todo'), check('d', 'todo'), check('e', 'problem')]
/** How well the words drawn at the end of a row are read on what lies behind them, in each theme. */
const read = (row: Locator) => row.evaluate((el) => {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const rgba = (v: string) => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data] }
  const light = (v: number[]) => { const [r, g, b] = v.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
  ;(el as HTMLElement).style.transition = 'none'
  const worn = document.documentElement.dataset['theme'], out: Record<string, number> = {}
  for (const theme of ['vocorum', 'light', 'ash', 'dark', 'onyx']) {
    document.documentElement.dataset['theme'] = theme
    let behind = [255, 255, 255]
    const grounds: number[][] = []
    for (let e: Element | null = el; e; e = e.parentElement) grounds.unshift(rgba(getComputedStyle(e).backgroundColor))
    for (const [r, g, b, a] of grounds) behind = [r!, g!, b!].map((n, i) => n * a! / 255 + behind[i]! * (1 - a! / 255))
    const [x, y] = [light(rgba(getComputedStyle(el, '::after').color).slice(0, 3)), light(behind)].sort((m, n) => n - m) as [number, number]
    out[theme] = Math.round((x + 0.05) / (y + 0.05) * 100) / 100
  }
  if (worn) document.documentElement.dataset['theme'] = worn; else delete document.documentElement.dataset['theme']
  return out
})
const ends = (row: Locator) => row.evaluate((el) => ({ drawn: el.hasAttribute('aria-description') ? getComputedStyle(el, '::after').content : null, says: el.getAttribute('aria-description'), tone: el.getAttribute('data-tone') }))
const NOTHING = { drawn: null, says: null, tone: null }

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: the list says what waits behind a row, from what the app knows already`, async () => {
  const p = await f.page(size)
  try {
    let asked = 0, rows = OPEN, checked = Date.now() - 60_000, pending: object[] = [{ commit: 'b'.repeat(40), date: new Date().toISOString(), title: 'A made-up change', notes: [] }]
    await p.route('**/client/setup/health*', (r) => { asked++; return r.fulfill({ json: { checked_at: checked, servers_checked_at: null, rows } }) })
    await p.route('**/client/hub/update{,/check}', (r) => r.fulfill({ json: { mode: 'notify', run: null, checked: { supported: true, current: { commit: 'a'.repeat(40), date: new Date().toISOString(), title: 'Made up', notes: [] }, checked_at: Date.now(), available: pending, blocked: null } } }))
    const s = await settings(p, size), health = s.row('Setup and health'), updates = s.row('Updates')
    // Nobody has looked yet: it says nothing, and does not have the hub look either.
    expect(await ends(health)).toEqual(NOTHING)
    await expect.poll(() => ends(updates)).toEqual({ drawn: '"Ready"', says: 'Ready', tone: 'ok' })
    expect(asked).toBe(0)

    // A phone has each in a row.
    const phone = size === 'phone', rest = phone ? s.page.getByRole('button', { name: / fine$/ }) : s.page.locator('.settings-health-rest'), note = s.page.locator(phone ? '.settings-item' : '.settings-note').first()
    const said = async () => (await note.innerText()).replace(phone ? '\n' : /$/, phone ? '. ' : '')
    await s.to('Setup and health')
    await rest.waitFor()
    expect(await rest.locator('.state-sign.ok').count()).toBe(1)
    expect(await note.locator('.state-sign').count()).toBe(0)
    await s.back()
    const three = { drawn: phone ? '"3 need you"' : '"3"', says: '3 need you', tone: 'warn' }
    await expect.poll(() => ends(health)).toEqual(three)
    // The page's name keeps its whole room.
    expect(await health.locator('span').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    // Read on the row as it is, and on a computer as the one he is on.
    for (const row of [health, updates]) expect(Math.min(...Object.values(await read(row)))).toBeGreaterThanOrEqual(4.5)
    if (size === 'desktop') { await s.to('Updates'); expect(Math.min(...Object.values(await read(updates)))).toBeGreaterThanOrEqual(4.5) }

    // Kept on the device: there as he opens it again, and still nobody is asked. Nothing is ready any more.
    pending = []
    const before = asked
    await p.reload()
    await s.open()
    await expect.poll(() => ends(health)).toEqual(three)
    expect(await ends(updates)).toEqual(NOTHING)
    expect(asked).toBe(before)

    rows = FINE
    await s.to('Setup and health')
    await expect.poll(said).toMatch(/^All set\. Checked /)
    expect(await note.locator('.state-sign.ok').count()).toBe(1)
    await s.back()
    expect(await ends(health)).toEqual(NOTHING)

    // What was looked at on another day says nothing about today.
    rows = OPEN; checked = Date.now() - DAY - HOUR
    await s.to('Setup and health')
    if (size === 'desktop') { await s.to('My Account'); await s.to('Setup and health') }
    await expect.poll(said).toMatch(/^3 things need you\. /)
    await s.back()
    expect(await ends(health)).toEqual(NOTHING)
  } finally { await p.context().close() }
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: push where this browser cannot is the one card with an edge, beside its words`, async () => {
  for (const can of [false, true]) {
    const p = await f.page(size)
    try {
      // The WebKit of these tests has none of its own.
      await p.addInitScript(can ? "window.PushManager ??= class {}; window.Notification ??= class { static permission = 'default' }" : 'delete window.PushManager')
      const s = await settings(p, size)
      await s.to('Notifications')
      const push = s.page.locator('.settings-item', { hasText: 'Push notifications' })
      await push.waitFor()
      const edges = await s.page.locator('[data-edge]').evaluateAll((all) => all.map((el) => [el.getAttribute('data-edge'), el.querySelector('.settings-label')!.textContent]))
      expect(edges).toEqual(can ? [] : [['info', 'Push notifications']])
      if (can) continue
      const at = await push.evaluate((el) => {
        const bar = getComputedStyle(el, '::before'), words = el.querySelector('.settings-label')!.getBoundingClientRect().left, heading = el.closest('.settings-group')!.querySelector('.settings-heading')!.getBoundingClientRect().left
        return { ends: el.getBoundingClientRect().left + parseFloat(bar.left) + 5, words, heading, background: bar.backgroundImage }
      })
      expect(at.ends).toBeLessThanOrEqual(at.words - 8)
      expect(at.background).toContain('gradient')
      // On a computer it has no card to stand in, and its words stay in line with all others.
      if (size === 'desktop') expect(at.words).toBe(at.heading)
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!behaviour)('everyone an administrator is such a catch while it is on, a role that is one is not', async () => {
  const p = await f.page('desktop')
  try {
    let on = true
    await rewriteState(p, (s) => ({ ...s, roles: Object.fromEntries(Object.entries(s.roles ?? {}).map(([guild, all]) => [guild, [...all.map((r) => (r.id === guild ? { ...r, permissions: String(on ? BigInt(r.permissions) | 8n : BigInt(r.permissions) & ~8n) } : r)),
      { ...all.find((r) => r.id === guild)!, id: '999', name: 'Keepers', position: 1, permissions: '8' }]])) }))
    const edges = () => p.locator('.settings-layer [data-edge]').evaluateAll((all) => all.map((el) => [el.getAttribute('data-edge'), el.querySelector('.settings-label')!.textContent]))
    const server = async (name: string) => {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      await p.locator('.settings-nav-item', { hasText: new RegExp(`^${name}$`) }).click()
    }
    const administrator = p.locator('.settings-item', { hasText: 'Administrator' })
    await server('Permissions')
    await administrator.waitFor()
    expect(await edges()).toEqual([['warn', 'Administrator']])
    await p.locator('.settings-nav-item', { hasText: /^Roles$/ }).click()
    for (const [role, has] of [['Keepers', []], ['@everyone', [['warn', 'Administrator']]]] as const) {
      await p.locator('.settings-layer').getByRole('button', { name: `Edit ${role}`, exact: true }).click()
      await administrator.waitFor()
      expect(await administrator.getByRole('switch').getAttribute('aria-checked')).toBe('true')
      expect(await edges(), role).toEqual(has)
      await p.locator('.settings-nav-item', { hasText: /^Members$/ }).click()
      await p.locator('.settings-nav-item', { hasText: /^Roles$/ }).click()
    }
    on = false
    await p.reload()
    await server('Permissions')
    await administrator.waitFor()
    expect(await edges()).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

/** The lines between two rows in sight: what the row under one begins with, and how far from where its words start it begins. */
const lines = (page: Locator) => page.locator('.settings-phone-row, .settings-item, .settings-radio, .settings-channel, .settings-list > *').evaluateAll((rows) => rows.flatMap((row) => {
  // The mark of a choice stands at the end of its row, though it is written first.
  const line = getComputedStyle(row, '::before'), holds = row.matches('.settings-member') ? row.firstElementChild! : row, first = [...holds.children].find((el) => !el.matches('input, .settings-dot'))!
  if (line.content === 'none' || line.height !== '1px' || !row.getClientRects().length) return []
  const words = holds.querySelector(':scope > :is(.settings-item-text, .settings-radio-text, .welcome-text)') ?? (row.matches('.settings-phone-row') ? holds.querySelector('span')! : first)
  const sign = first === words ? 'words' : (first.getAttribute('class') ?? '').split(' ')[0] || first.localName
  return [{ row: `${row.classList[0] ?? row.localName}: ${sign}`, off: Math.round((row.getBoundingClientRect().left + parseFloat(line.left) - words.getBoundingClientRect().left) * 10) / 10 }]
}))

/** How tall the bar over a page is, and the line under it. */
const bar = (push: Locator) => push.locator('.settings-phone-head').evaluate((el) => [el.getBoundingClientRect().height, parseFloat(getComputedStyle(el).borderBottomWidth)])

test.skipIf(!behaviour)('phone: a line stands under the bar of every page, and the line between two rows starts where the words do, whatever the row begins with', async () => {
  const p = await f.page('phone')
  try {
    // Two of all that a row can begin with.
    await p.route('**/client/devices', (r) => r.fulfill({ json: { devices: [device('Studio', 'macos', true), device('Attic', 'windows', false)] } }))
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: OPEN } }))
    await p.route('**/client/setup/extras', (r) => r.fulfill({ json: ['talk', 'voice-notes', 'updates'].map((id) => ({ id, state: 'off', line: 'A line' })) }))
    await p.route(/\/client\/backup(\?places)?$/, (r) => r.fulfill({ json: { choice: 'folder', folder: '/media/attic', name: 'Attic', running: false, looking: false, found: [], here: { at: Date.now() - HOUR, bytes: 84e6 }, there: { at: Date.now() - HOUR, bytes: 6e9 } } }))
    const seen = new Set<string>(), s = await settings(p, 'phone', (s) => {
      const role = (guild: string, id: string, name: string, position: number, permissions: string) => ({ ...s.roles![guild]!.find((r) => r.id === guild)!, id, name, position, permissions })
      return { roles: Object.fromEntries(Object.entries(s.roles ?? {}).map(([guild, all]) => [guild, [...all, role(guild, '901', 'Keepers', 1, '16'), role(guild, '902', 'Pilots', 2, '32')]])),
        members: Object.fromEntries(Object.entries(s.members ?? {}).map(([guild, all]) => [guild, all.map((m) => ({ ...m, roles: ['901', '902'] }))])) }
    })
    const read = async (page: string, at: Locator) => {
      await expect.poll(() => at.locator('.outlines').count(), { message: page }).toBe(0)
      const all = await lines(at)
      expect(all.filter((line) => line.off), page).toEqual([])
      for (const { row } of all) seen.add(row)
    }
    const every = async () => {
      const list = p.locator('.settings-push.list')
      await read('the list', list)
      // The list itself has none.
      expect((await bar(list))[1]).toBe(0)
      // Help leads out of Settings.
      for (const name of (await list.locator('.settings-phone-row:not(.red) > span').allInnerTexts()).filter((name) => name !== 'Help')) {
        await s.to(name)
        await s.page.waitFor()
        await read(name, s.page)
        expect(await bar(p.locator('.settings-push.page')), name).toEqual([74, 1])
        const behind = async (row: Locator, what: string) => {
          const over = p.locator('.settings-behind > .behind')
          await row.tap()
          await read(what, over.locator('.settings-content'))
          expect(await bar(over), what).toEqual([74, 1])
          await over.getByRole('button', { name: 'Back' }).tap()
          await over.waitFor({ state: 'detached' })
        }
        if (name === 'Setup and health') { await behind(s.page.getByRole('button', { name: / fine$/ }), 'the checks that are fine'); await behind(s.page.getByRole('button', { name: /^Not on yet/ }), 'what is not on yet') }
        if (/^(Devices|Updates)$/.test(name)) await behind(s.page.locator('.settings-item.opens:has(.settings-device)').first(), `${name}, a device`)
        if (name === 'Updates') await behind(s.page.getByRole('button', { name: /^Automatic updates/ }), 'the switches of automatic updates')
        if (name === 'Roles') await behind(s.page.locator('.settings-item', { hasText: 'Keepers' }), 'a role')
        if (name === 'Members') { await behind(s.page.getByRole('button', { name: 'Invite a person' }), 'the invite'); await behind(s.page.locator('.settings-item:has(.member-avatar)').first(), 'a member') }
        await s.back()
      }
    }
    await every()
    await f.go(p, '#/channels')
    await p.locator('.side-title').first().tap()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).tap()
    await p.locator('.settings-phone-row').first().waitFor()
    await every()
    expect([...seen].sort()).toEqual(['settings-item: member-avatar', 'settings-item: settings-device', 'settings-item: settings-role-dot', 'settings-item: state-sign', 'settings-item: svg', 'settings-item: words', 'settings-list-row: avatar',
      'settings-list-row: settings-role-dot', 'settings-phone-row: svg', 'settings-radio: words'])
  } finally { await p.context().close() }
}, 150_000)

test.skipIf(!behaviour)('phone: a choice is one card, and only its mark at the right says what is chosen', async () => {
  const p = await f.page('phone')
  try {
    const s = await settings(p, 'phone')
    await s.to('Notifications')
    const rows = s.page.locator('.settings-radio')
    await rows.nth(2).waitFor()
    const read = await rows.evaluateAll((all) => all.map((row) => {
      const { backgroundColor, boxShadow } = getComputedStyle(row), at = row.getBoundingClientRect(), card = row.parentElement!.getBoundingClientRect()
      return { chosen: row.matches('.on'), look: [backgroundColor, boxShadow], from: at.top - (row.previousElementSibling?.getBoundingClientRect().bottom ?? card.top), end: at.right - row.querySelector('.settings-dot')!.getBoundingClientRect().right }
    }))
    expect(read.filter((row) => row.chosen)).toHaveLength(1)
    for (const { look, from, end } of read) expect({ look, from, end }).toEqual({ look: ['rgba(0, 0, 0, 0)', 'none'], from: 0, end: 16 })
  } finally { await p.context().close() }
}, 60_000)

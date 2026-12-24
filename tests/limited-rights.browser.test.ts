// What a person with some of the rights is shown: only what the hub would let him do (src/settings.ts, src/members.ts).
// Each of these was offered and refused after the press.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const VIEW = 1n << 10n, READ = 1n << 16n, SEND = 1n << 11n, CHANNELS = 1n << 4n, SERVER = 1n << 5n, ROLES = 1n << 28n
const SEES = VIEW | READ | SEND

/** The hub's list, with these channels in it, read by somebody who has `rights` in the server. */
async function as(rights: bigint) {
  const p = await f.page('desktop'), guild = f.demo.website.guildId
  p.setDefaultTimeout(6000)
  const id = { fruit: snowflake(), trees: snowflake(), pears: snowflake(), plums: snowflake(), oaks: snowflake(), role: snowflake(), high: snowflake(), kimaki: snowflake(), helpers: snowflake(), boss: snowflake(), junior: snowflake() }
  const channel = (key: 'fruit' | 'trees' | 'pears' | 'plums' | 'oaks', mine: bigint, position: number, parent: string | null) =>
    ({ id: id[key], name: key, type: parent ? 0 : 4, position, parent_id: parent, guild_id: guild, permissions: String(SEES | mine), permission_overwrites: [] as unknown[] })
  // Fruit is his to manage, Trees is not.
  const rows = [channel('fruit', CHANNELS, 90, null), channel('trees', 0n, 91, null), channel('pears', CHANNELS, 0, id.fruit), channel('plums', CHANNELS, 1, id.fruit), channel('oaks', 0n, 0, id.trees)]
  rows[2]!.permission_overwrites = [{ id: guild, type: 0, allow: String(SEND), deny: '0' }]
  rows[3]!.permission_overwrites = [{ id: guild, type: 0, allow: '0', deny: String(1n << 13n) }]
  await rewriteState(p, (s) => {
    const role = (key: 'role' | 'high' | 'kimaki' | 'helpers', name: string, position: number, permissions = 0n) => ({ id: id[key], name, position, permissions: String(permissions), color: 0, hoist: false, mentionable: false })
    s.hub_owner = false
    for (const g of s.guilds ?? []) if (g.id === guild) Object.assign(g, { permissions: String(rights), owner_id: snowflake() })
    for (const c of s.channels) if ('guild_id' in c && c.guild_id === guild) c.permissions = String(SEES)
    s.channels.push(...(rows as unknown as typeof s.channels))
    const person = (key: 'boss' | 'junior', name: string) => ({ ...s.users.find((u) => u.id === s.me.id)!, id: id[key], username: name.toLowerCase(), global_name: name })
    s.users.push(person('boss', 'Robin'), person('junior', 'Sam'))
    Object.assign(s, {
      roles: { ...s.roles, [guild]: [{ id: guild, name: '@everyone', position: 0, permissions: String(SEES), color: 0, hoist: false, mentionable: false }, role('kimaki', 'kimaki', 1), role('helpers', 'Helpers', 2), role('role', 'Gardeners', 3, rights), role('high', 'Head', 5)] },
      members: { ...s.members, [guild]: [{ user_id: s.me.id, roles: [id.role] }, { user_id: id.boss, roles: [id.high] }, { user_id: id.junior, roles: [] }] },
    })
    return s
  })
  await f.go(p, `#/c/${id.pears}`)
  const row = (key: keyof typeof id) => p.locator(`.sidebar [data-nav="${id[key]}"]`)
  const menu = async (key: keyof typeof id) => {
    await row(key).click({ button: 'right' })
    const items = p.locator('.sheet').getByRole('menuitem')
    await items.first().waitFor()
    return items.allInnerTexts().then((all) => all.map((x) => x.trim()))
  }
  return { p, id, row, menu }
}

test.skipIf(!behaviour)('who manages one category, not the server, is offered no new channel, no copy and no drag', async () => {
  const { p, menu, row } = await as(SEES)
  try {
    const items = await menu('pears')
    expect(items).toContain('Edit Channel')
    expect(items).toContain('Delete Channel')
    for (const no of ['Duplicate Channel', 'Create Text Channel', 'Move to']) expect(items).not.toContain(no)
    await p.keyboard.press('Escape')
    const head = p.locator('.category-head', { hasText: 'fruit' })
    await head.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Category' }).waitFor()
    expect(await p.getByRole('menuitem', { name: 'Create Channel' }).count()).toBe(0)
    await p.keyboard.press('Escape')
    expect(await p.locator('.sidebar .category-add').count()).toBe(0)
    expect(await row('pears').getAttribute('draggable')).not.toBe('true')
    // Its first page: members and roles are added by who manages roles.
    await p.getByRole('button', { name: 'Edit Channel' }).last().waitFor()
    expect(await p.getByRole('button', { name: 'Add members or roles' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('who manages channels moves and copies what is his, and nothing into a category that is not', async () => {
  const { p, id, menu, row } = await as(SEES | CHANNELS)
  try {
    const items = await menu('pears')
    expect(items).toContain('Duplicate Channel')
    expect(items).toContain('Create Text Channel')
    await p.keyboard.press('Escape')
    // The other one denies a right he has not: a copy would hand that on.
    const other = await menu('plums')
    expect(other).not.toContain('Duplicate Channel')
    expect(other).toContain('Create Text Channel')
    await p.keyboard.press('Escape')
    expect(await row('pears').getAttribute('draggable')).toBe('true')
    expect(await row('oaks').getAttribute('draggable')).not.toBe('true')
    // The place a drag would go to is marked only where the hub takes it.
    const marked = (to: 'plums' | 'oaks') => p.evaluate(async ({ from, to }) => {
      const at = (x: string) => document.querySelector(`.sidebar [data-nav="${x}"]`)!, data = new DataTransfer()
      const fire = (el: Element, type: string) => { const r = el.getBoundingClientRect(); return !el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: r.left + 5, clientY: r.bottom - 2 })) }
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      fire(at(from), 'dragstart'); await frame()
      const takes = fire(at(to), 'dragover'); await frame()
      fire(at(from), 'dragend'); await frame()
      return takes
    }, { from: id.pears, to: id[to] })
    expect(await marked('plums')).toBe(true)
    expect(await marked('oaks')).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a member ranked above him is not his to remove, and the hub\'s own roles are not his to give', async () => {
  const { p } = await as(SEES | SERVER | ROLES)
  try {
    await p.getByRole('button', { name: 'Home', exact: true }).last().click()
    await p.getByRole('menuitem', { name: 'Server Settings' }).click()
    await p.locator('.settings-nav').getByRole('button', { name: 'Members', exact: true }).click()
    const member = (name: string) => p.locator('.settings-member', { hasText: name })
    await member('Sam').waitFor()
    await member('Sam').getByRole('button', { name: 'More for Sam' }).click()
    await p.getByRole('menuitem', { name: 'Remove from Server' }).waitFor()
    await p.keyboard.press('Escape')
    expect(await member('Robin').getByRole('button', { name: 'More for Robin' }).count()).toBe(0)
    const given = await member('Sam').getByLabel('Add a role to Sam').locator('option').allInnerTexts()
    expect(given).toContain('Helpers')
    expect(given).not.toContain('kimaki')
  } finally { await p.context().close() }
}, 60_000)

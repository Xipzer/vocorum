import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

// The Hub accepts complete replacements. Simulate a late first reply
// separately from a late first commit, then check against a fresh state.
const cases = [
  'reverse replies', 'reverse acceptance', 'close', 'reopen', 'clear', 'refuse last',
  'refuse first', 'regrant', 'viewer replacement', 'independent', 'clear alone', 'other guild',
  'closed regrant', 'snapshot regrant', 'reopen refused', 'viewer late success', 'regrant fresh choice',
  'wrong receipt', 'unrelated field',
] as const
for (const kind of ['category', 'tags']) for (const step of [...cases, ...(kind === 'tags' ? ['starter'] : [])]) test.skipIf(!behaviour)(`${kind}: ${step}`, async () => {
  const tags = kind === 'tags'
  const guild = f.demo.website.guildId
  const target = tags ? (await f.demo.kimaki.threads.create({ name: 'Selection example' })).id : f.demo.website.id
  const peer = tags ? (await f.demo.kimaki.threads.create({ name: 'Independent example' })).id : f.demo.kimaki.id
  const p = await f.page('desktop', { theme: tags ? 'dark' : 'vocorum' })
  p.setDefaultTimeout(3500)
  const a = snowflake(), b = snowflake(), c = snowflake(), other = snowflake()
  const names = new Map([[a, 'Initial'], [b, 'Blue'], [c, 'Copper']])
  const field = tags ? 'applied_tags' : 'parent_id'
  const alone = step === 'clear alone', clear = step === 'clear'
  const independent = step === 'independent'
  const revoked = step.includes('regrant'), viewer = step.startsWith('viewer')
  const retry = step === 'regrant fresh choice'
  const decline = step === 'refuse last' || step === 'reopen refused'
  const wrong = step === 'wrong receipt'
  const starter = step === 'starter'
  const reverse = step === 'reverse acceptance' || step === 'close' || step === 'reopen' || clear
  const initial = tags ? alone || starter ? [a] : clear ? [b, c] : [] : a
  const first = tags ? alone ? [] : clear ? [c] : starter ? [a, b] : [b] : alone ? null : b
  const last = tags ? clear ? [] : independent || retry ? [c] : starter ? [a, b, c] : [b, c] : clear ? null : c
  const rows = new Map<string, object>()
  const stored = new Map<string, unknown>([[target, initial], [peer, initial]])
  const held = Promise.withResolvers<void>()
  const writes: Array<{ id: string; body: object; replacement: boolean; beforeRelease: boolean }> = []
  let released = false, replacement = false, allowed = true, active = target
  const dialog = p.getByRole('dialog', { name: 'Channel settings' })
  const category = dialog.getByLabel('Category', { exact: true })
  const picker = dialog.getByRole('group', { name: 'Tags' })
  const control = tags ? picker.getByRole('button', { name: 'Blue' }) : category
  const frame = () => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const open = async (id = target) => {
    active = id
    await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
    await p.locator('.chat-header button[aria-label="More"]').click()
    await p.locator('.sheet-item', { hasText: tags ? 'Edit Thread' : 'Edit Channel' }).click()
    await control.waitFor()
    await frame()
  }
  const close = async () => {
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  const read = async () => {
    await frame()
    const selected = tags ? await picker.locator('[aria-pressed=true]').allTextContents() : await category.inputValue()
    return { selected, alerts: await dialog.getByRole('alert').allTextContents(), disabled: await control.isDisabled() }
  }
  const pick = async (id: string) => {
    if (tags) await picker.getByRole('button', { name: names.get(id)!, exact: true }).click()
    else await category.selectOption(id)
    await frame()
  }
  const refresh = async (event: string, guild_id = guild) => {
    const state = p.waitForResponse('**/client/state')
    f.hub.events.send(event, { guild_id, id: guild_id })
    const snapshot = await (await state).json()
    const row = (tags ? snapshot.threads : snapshot.channels).find((r: { id: string }) => r.id === active)
    await frame()
    return row[field]
  }
  const show = (value: unknown) => Array.isArray(value) ? value.filter(v => !starter || v !== a).map(v => names.get(v)) : value ?? ''
  const endpoint = '**/client/channels/*/settings'
  try {
    await rewriteState(p, s => {
      if (replacement) {
        s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: other, global_name: 'Replacement' })
        s.me.id = other
      }
      const permissions = allowed && !starter ? '8' : '66560'
      if (tags) {
        Object.assign(s.channels.find(row => row.id === f.demo.kimaki.id)!, {
          type: 15, permissions, available_tags: [...names].map(([id, name]) => ({ id, name, moderated: starter && id === a, emoji_id: null, emoji_name: null })),
        })
      } else {
        for (const [id, name] of names) s.channels.push({ id, name, type: 4, position: s.channels.length, guild_id: guild, permissions: '8', parent_id: null, permission_overwrites: [] })
      }
      for (const row of tags ? s.threads : s.channels) if (stored.has(row.id)) {
        Object.assign(row, { permissions, owner_id: starter ? s.me.id : '100', [field]: stored.get(row.id) })
        rows.set(row.id, { ...row })
      }
      return s
    })
    await p.route(endpoint, async route => {
      const req = route.request()
      const id = new URL(req.url()).pathname.split('/').at(-2)!
      const body = req.postDataJSON()
      const n = writes.push({ id, body, replacement, beforeRelease: !released })
      const denied = n === 1 ? step === 'refuse first' || step === 'viewer replacement' || revoked : decline
      const result = { ...rows.get(id), ...body }
      if (n === 1 && reverse) await held.promise
      if (n === 2 && wrong) Object.assign(result, { [field]: initial })
      else if (!denied) stored.set(id, body[field])
      if (n === 1 && !reverse) await held.promise
      await route.fulfill(denied ? { status: 403, json: { error: `Refused ${n}` } } : { json: result })
    })
    await f.go(p, `#/c/${target}`)
    await open()
    expect((await read()).selected).toEqual(show(initial))
    await pick(alone ? tags ? a : '' : b)
    await expect.poll(() => writes.length).toBe(1)
    if (step === 'reopen' || independent) {
      await close()
      await open(independent ? peer : target)
      expect((await read()).selected).toEqual(show(independent ? initial : first))
    }
    if (!alone) {
      await pick(clear && !tags ? '' : c)
      if (!independent) {
        expect((await read()).selected).toEqual(show(retry && tags ? [b, c] : last))
        expect(writes.length).toBe(1)
      }
    }
    if (independent) {
      await expect.poll(() => writes.length).toBe(2)
      expect((await read()).selected).toEqual(show(last))
    }
    if (step === 'close' || step === 'closed regrant') await close()
    if (step === 'reopen refused') { await close(); await open() }
    if (revoked) {
      const event = step === 'snapshot regrant' ? 'GUILD_CREATE' : 'ACCESS_CHANGED'
      allowed = false
      await refresh(event)
      if (step !== 'closed regrant') expect((await read()).disabled).toBe(true)
      allowed = true
      await refresh(event)
      if (step === 'closed regrant') await open()
      expect((await read()).disabled).toBe(false)
      expect.soft((await read()).selected).toEqual(show(initial))
      if (retry) await pick(c)
    }
    if (viewer) {
      replacement = true
      stored.set(target, initial)
      await refresh('ACCESS_CHANGED')
      await dialog.waitFor({ state: 'detached' })
      await open()
      expect((await read()).selected).toEqual(show(initial))
    }
    if (step === 'other guild') await refresh('ACCESS_CHANGED', other)
    const name = dialog.getByRole('textbox', { name: tags ? 'Thread name' : 'Channel name', exact: true })
    if (step === 'unrelated field') {
      f.hub.events.send(tags ? 'THREAD_UPDATE' : 'CHANNEL_UPDATE', { ...rows.get(target), name: 'updated' })
      await expect.poll(() => name.inputValue()).toBe('updated')
    }
    const reply = p.waitForResponse(r => r.request().method() === 'PATCH' && r.request().postDataJSON()[field] !== undefined)
    const expectSecond = retry || (!alone && !revoked && !viewer)
    const next = expectSecond && !independent ? p.waitForResponse(r => r.request().method() === 'PATCH' && JSON.stringify(r.request().postDataJSON()[field]) === JSON.stringify(last)) : null
    released = true
    held.resolve()
    await (await reply).finished()
    if (next) await (await next).finished()
    await frame()
    if (step === 'close') await open()
    const settled = await read()
    if (step === 'unrelated field') expect(await name.inputValue()).toBe('updated')
    await close()
    await open(active)
    const reopened = await read()
    const actual = await refresh('GUILD_CREATE')
    const fresh = await read()
    const wanted = (revoked && !retry) || viewer ? initial : alone || decline || wrong ? first : last
    expect.soft(settled.selected).toEqual(show(wanted))
    expect.soft(reopened.selected).toEqual(show(wanted))
    expect.soft(actual).toEqual(wanted)
    expect.soft(fresh.selected).toEqual(show(wanted))
    if (wrong) expect(settled.alerts.length).toBe(1)
    else if (!revoked || retry) expect.soft(settled.alerts).toEqual(decline ? ['Refused 2'] : [])
    expect.soft(writes).toEqual([
      { id: target, body: { [field]: first }, replacement: false, beforeRelease: true },
      ...(expectSecond ? [{ id: independent ? peer : target, body: { [field]: last }, replacement: false, beforeRelease: independent }] : []),
    ])
    if (independent) {
      await close()
      await open()
      expect((await read()).selected).toEqual(show(first))
    }
  } finally {
    held.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 25_000)

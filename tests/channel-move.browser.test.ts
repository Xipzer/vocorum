import { beforeAll, afterAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

// Delay validation separately from delivery of an already committed move.
// A late full read must agree with the selection after reopening Settings.
const cases = [
  'settings menu reverse', 'menu settings reverse', 'settings drag reverse', 'drag settings reverse',
  'menu drag reverse', 'drag menu reverse', 'menu menu reverse', 'drag drag reverse',
  'menu settings replies', 'settings menu replies', 'menu settings clear', 'drag settings clear',
  'settings drag clear', 'settings menu refuse', 'menu settings refuse', 'drag settings refuse',
  'settings drag refuse', 'menu settings first refused', 'settings menu regrant', 'settings drag regrant',
  'drag settings viewer', 'menu settings viewer', 'settings menu independent', 'settings drag independent',
  'stale destination', 'stale source', 'stale regrant', 'stale access', 'stale moved',
  'settings menu lost', 'drag settings lost', 'settings drag back', 'settings menu back',
  'settings drag then menu', 'menu drag then settings', 'menu settings regrant',
  'menu drag lost', 'menu settings lost before commit', 'settings drag same',
] as const
for (const step of cases) test.skipIf(!behaviour)(`channel move: ${step}`, async () => {
  const p = await f.page('desktop', { theme: step.includes('drag') ? 'dark' : 'vocorum' })
  p.setDefaultTimeout(3200)
  const guild = f.demo.website.guildId
  const [from, to] = step.split(' ')
  const stale = from === 'stale', clear = step.endsWith('clear'), independent = step.endsWith('independent')
  const refuse = step.endsWith('refuse'), denied = step.endsWith('first refused')
  const revoked = step.endsWith('regrant'), viewer = step.endsWith('viewer'), lost = step.includes('lost')
  const third = step.includes(' then '), same = step === 'settings drag same'
  const back = step.endsWith('back')
  const reverse = !step.endsWith('replies') && !refuse && !independent
  const item = (name: string, type: 0 | 4, position: number, parent_id: string | null = null) => ({
    id: snowflake(), name, type, position, parent_id, guild_id: guild, permissions: '8', permission_overwrites: [],
  })
  const a = item('Apricot', 4, 0), b = item('Berry', 4, 1), c = item('Cherry', 4, 2)
  const src = item('oranges', 0, 1, a.id), peer = item('plums', 0, 2, a.id)
  const root = item('ungrouped', 0, 0), home = item('lemons', 0, 0, a.id)
  const blue = item('blue', 0, 0, b.id), black = item('black', 0, 1, b.id)
  const red = item('red', 0, 0, c.id), pink = item('pink', 0, 1, c.id)
  const all = [a, b, c, src, peer, home, root, blue, black, red, pink]
  const other = snowflake()
  const rows = structuredClone(all)
  let replacement = false, released = false
  const row = (id: string) => rows.find(r => r.id === id)!
  type Move = { id: string; position?: number; parent_id?: string | null }
  const writes: Array<{ path: string; moves: Move[]; released: boolean; replacement: boolean }> = []
  const gate = Promise.withResolvers<void>()
  const dialog = p.getByRole('dialog', { name: 'Channel settings' })
  const select = dialog.getByLabel('Category', { exact: true })
  const button = (id: string) => p.locator(`.sidebar [data-nav="${id}"]`)
  const menuItem = (name: string) => p.getByRole('menuitem', { name, exact: true })
  const fly = (name: string) => p.locator('.sheet-fly').getByRole('menuitem', { name, exact: true })
  const frames = () => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const open = async (id: string) => {
    await button(id).click({ button: 'right' })
    await menuItem('Edit Channel').click()
    await select.waitFor()
    await frames()
  }
  const close = async () => {
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await frames()
  }
  const menu = async (id: string) => {
    await button(id).click({ button: 'right' })
    await menuItem('Move to').click()
    await p.locator('.sheet-fly').waitFor()
  }
  const move = async (method: string, id: string, target: typeof b | null) => {
    if (method === 'settings') {
      await open(id)
      await select.selectOption(target?.id ?? '')
      await frames()
      await close()
    } else if (method === 'menu') {
      await menu(id)
      if (await fly(target!.name).count()) await fly(target!.name).click()
      else await p.keyboard.press('Escape')
    } else {
      const dest = target === b ? blue : target === c ? red : target === a ? home : root
      const source = button(id)
      const destination = button(dest.id)
      if (engine === 'webkit') {
        // Headless WebKit can finish dragTo without firing dragstart.
        // Drive the same DOM handlers and require the insertion line.
        const transfer = await p.evaluateHandle(() => new DataTransfer())
        try {
          await source.dispatchEvent('dragstart', { dataTransfer: transfer })
          await frames()
          const point = await destination.evaluate(el => {
            const box = el.getBoundingClientRect()
            return { clientX: box.x + 40, clientY: box.y + 4 }
          })
          await destination.dispatchEvent('dragover', { ...point, dataTransfer: transfer })
          await expect.poll(() => destination.evaluate(el => !!el.closest('.drop-before')), { timeout: 1500 }).toBe(true)
          await destination.dispatchEvent('drop', { ...point, dataTransfer: transfer })
          await source.dispatchEvent('dragend', { dataTransfer: transfer })
        } finally { await transfer.dispose() }
      } else {
        await source.dragTo(destination, { targetPosition: { x: 40, y: 4 } })
      }
    }
    await frames()
  }
  const refresh = async (type = 'GUILD_CREATE') => {
    const reply = p.waitForResponse('**/client/state')
    f.hub.events.send(type, { guild_id: guild, id: guild })
    const state = await (await reply).json()
    const result = (state.channels as typeof rows).filter(r => rows.some(x => x.id === r.id))
    await frames()
    return result
  }
  try {
    await rewriteState(p, s => {
      if (replacement) {
        s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: other, global_name: 'Next' })
        s.me.id = other
      }
      for (const channel of rows) {
        if (channel.type === 4) s.channels.push({ ...channel, type: 4, parent_id: null })
        else s.channels.push({ ...channel, type: 0 })
      }
      return s
    })
    await p.route(/\/client\/(?:channels\/\d+\/settings|guilds\/\d+\/channels)$/, async r => {
      const req = r.request()
      if (req.method() !== 'PATCH') return r.abort()
      const path = new URL(req.url()).pathname, body = req.postDataJSON()
      const bulk = Array.isArray(body)
      const moves: Move[] = bulk ? body : [{ id: path.split('/').at(-2)!, ...body }]
      const n = writes.push({ path, moves, replacement, released })
      const refused = stale ? ['stale source', 'stale destination', 'stale access'].includes(step) : n === 1 ? denied || revoked || viewer : refuse
      if (n === 1 && reverse && !stale) await gate.promise
      if (n === 1 && step.endsWith('before commit')) return r.abort('failed')
      const changed: typeof rows = []
      if (!refused) for (const m of moves) {
        const live = row(m.id)
        if (!live || (bulk && live.position === m.position && (m.parent_id === undefined || m.parent_id === live.parent_id))) continue
        Object.assign(live, m)
        changed.push({ ...live })
      }
      if (n === 1 && !reverse && !stale) await gate.promise
      if (n === 1 && lost) return r.abort('failed')
      if (refused) return r.fulfill({ status: step === 'stale destination' ? 400 : 403, json: { error: `Move ${n} refused` } })
      await r.fulfill({ json: bulk ? { channels: changed } : changed[0] })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (stale) {
      await menu(src.id)
      const change = step === 'stale destination' ? b : src
      if (step === 'stale moved') row(src.id).parent_id = c.id
      else row(change.id).permissions = '66560'
      if (step === 'stale access') await refresh('ACCESS_CHANGED')
      else if (revoked) {
        await refresh()
        row(src.id).permissions = '8'
        await refresh()
      } else {
        f.hub.events.send('CHANNEL_UPDATE', row(change.id))
        await f.hub.events.flush()
        await frames()
      }
      const offered = await fly(b.name).isVisible()
      if (offered) await fly(b.name).click()
      await frames()
      const fresh = await refresh()
      expect.soft(writes).toHaveLength(0)
      expect(fresh.find(r => r.id === src.id)?.parent_id).toBe(step === 'stale moved' ? c.id : a.id)
      return
    }
    const second = independent ? peer : src
    const target = clear ? null : back ? a : same ? b : c
    await move(from!, src.id, b)
    await expect.poll(() => writes.length).toBe(1)
    await move(to!, second.id, target)
    if (third) await move(step.endsWith('menu') ? 'menu' : 'settings', src.id, a)
    if (independent) await expect.poll(() => writes.length).toBe(2)
    else expect.soft(writes.length).toBe(1)
    if (viewer || revoked) {
      replacement = viewer
      if (revoked) row(src.id).permissions = '66560'
      await refresh('ACCESS_CHANGED')
      if (revoked) { row(src.id).permissions = '8'; await refresh('ACCESS_CHANGED') }
    }
    const done = lost ? p.waitForEvent('requestfailed', r => r.method() === 'PATCH') : p.waitForResponse(r => r.request().method() === 'PATCH').then(r => r.finished())
    released = true
    gate.resolve()
    await done
    await frames()
    const cancelled = revoked || viewer || lost
    if (!cancelled) await expect.poll(() => writes.length).toBe(third ? 3 : 2)
    await open(second.id)
    const shown = await select.inputValue()
    const fresh = await refresh()
    const saved = (id: string) => fresh.find(r => r.id === id)!
    const value = await select.inputValue()
    const wanted = revoked || viewer || third || step.endsWith('before commit') ? a.id : lost || refuse ? b.id : target?.id ?? null
    if (!lost) expect.soft(shown).toBe(wanted ?? '')
    expect.soft(saved(second.id).parent_id).toBe(wanted)
    expect.soft(value).toBe(wanted ?? '')
    expect(writes.length).toBe(cancelled ? 1 : third ? 3 : 2)
    for (const [index, write] of writes.entries()) {
      const id = index === 0 ? src.id : second.id
      const drag = (index === 0 ? from : index === 1 ? to : '') === 'drag'
      expect(write.path).toBe(drag ? `/client/guilds/${guild}/channels` : `/client/channels/${id}/settings`)
      expect(write.replacement).toBe(false)
      expect(write.released).toBe(index > 0 && !independent)
      expect(write.moves.filter(m => m.id !== id && 'parent_id' in m)).toEqual([])
      const parent = index === 0 ? b.id : index === 2 ? a.id : target?.id ?? null
      if (!same || index === 0) expect(write.moves.find(m => m.id === id)?.parent_id).toBe(parent)
    }
    if (independent) expect(saved(src.id).parent_id).toBe(b.id)
    if (from === 'drag' && !viewer && !denied) {
      expect.soft([saved(blue.id).position, saved(black.id).position]).toEqual([1, 2])
    }
    if (to === 'drag' && !refuse && !cancelled) {
      // The demo also has a channel without a category. The drop is
      // immediately before its anchor, which need not be the first row.
      const anchor = clear ? root : back ? home : same ? blue : red
      expect.soft(saved(second.id).position + 1).toBe(saved(anchor.id).position)
      if (same) expect([saved(blue.id).position, saved(black.id).position]).toEqual([1, 2])
      else if (!clear && !back) expect.soft([saved(red.id).position, saved(pink.id).position]).toEqual([1, 2])
    }
  } finally {
    gate.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 25_000)

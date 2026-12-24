import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const cases = [
  'up alone', 'down alone', 'up refused', 'up missing', 'up invalid',
  'button drag reverse', 'drag button reverse', 'button drag replies', 'drag button replies',
  'button reopen', 'button repeat', 'button refresh', 'drag button refresh', 'drag button shifted',
  'button drag disjoint', 'drag button disjoint', 'button disjoint', 'button refused disjoint',
  'button drag first refused', 'drag button first refused', 'button drag last refused', 'drag button last refused',
  'button drag lost', 'drag button lost', 'button drag lost before', 'drag button lost before',
  'button drag regrant', 'drag button regrant', 'button replace', 'button regrant', 'button reopen refused',
]
for (const category of [true, false]) for (const step of category ? cases : [...cases, 'drag button edge', 'drag button moved']) {
  const label = `${category ? 'category' : 'channel'} ${step}`
  test.skipIf(!behaviour)(`order buttons: ${label}`, async () => {
    const page = await f.page('desktop', { theme: category ? 'vocorum' : 'dark' })
    page.setDefaultTimeout(3500)
    const guild = f.demo.website.guildId
    const make = (name: string, position: number, parent_id: string | null = null) => ({
      id: snowflake(), name, position, guild_id: guild, parent_id, permissions: '8', permission_overwrites: [],
      type: parent_id ? 0 as const : 4 as const,
    })
    const categories = ['Acorn', 'Beech', 'Cedar', 'Dove'].map((n, i) => make(n, i + 1))
    const children = ['apple', 'berry', 'cherry', 'date'].map((n, i) => make(n, i, categories[0]!.id))
    const others = ['east', 'forest', 'garden'].map((n, i) => make(n, i, categories[1]!.id))
    const group = category ? categories : children
    const [a, b, c, d] = [group[0]!, group[1]!, group[2]!, group[3]!]
    const offset = Number(category)
    const all = [...categories, ...children, ...others, make('fig', 0, categories[2]!.id), make('grape', 0, categories[3]!.id)]
    let rows = structuredClone(all), workstation = '', released = false
    const live = (r: typeof a) => rows.find(x => x.id === r.id)!
    const firstDrag = step.startsWith('drag'), lastDrag = step.includes('button drag')
    const disjoint = step.endsWith('disjoint'), refresh = step.endsWith('refresh')
    const shifted = step.endsWith('shifted'), lost = step.includes('lost')
    const stale = step.endsWith('regrant') || step.endsWith('replace')
    const denied = step.includes('first refused') || step === 'up refused' || step === 'button refused disjoint' || shifted || stale || step.endsWith('moved')
    const refuseLast = step.endsWith('last refused') || step === 'button reopen refused'
    const single = /^(up|down) /.test(step) || step === 'button replace' || step === 'button regrant'
    const edge = step.endsWith('edge'), moved = step.endsWith('moved')
    const late = step.endsWith('replies') || refresh || disjoint
    const gate = Promise.withResolvers<void>()
    type Move = { id: string; position: number }
    const writes: Array<{ moves: Move[]; released: boolean }> = []
    const frame = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const layer = page.locator('.settings-layer')
    const button = (name: string) => layer.getByRole('button', { name, exact: true })
    const open = async () => {
      await page.locator('.side-title').click()
      await page.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
      await button('Channels').click()
      await button(`Edit ${a.name}`).waitFor()
      await frame()
    }
    const close = async () => {
      await page.keyboard.press('Escape')
      await layer.waitFor({ state: 'detached' })
      await frame()
    }
    const press = async (r: typeof a, by = 'up') => {
      await button(`Move ${r.name} ${by}`).click()
      await frame()
    }
    const locate = (r: typeof a) => r.type === 4
      ? page.locator('.sidebar .category-name').filter({ hasText: r.name })
      : page.locator(`.sidebar [data-nav="${r.id}"]`)
    const settingsOrder = async () => (await layer.locator('.settings-channel .settings-label').allTextContents())
      .filter(name => group.some(r => r.name === name))
    const order = async () => {
      const labels = await page.locator('.sidebar .category-name, .sidebar [data-nav]').evaluateAll(els => els.map(e => [e.getAttribute('data-nav'), e.textContent?.trim()]))
      return labels.flatMap(([id, text]) => group.filter(r => r.type === 4 ? !id && text === r.name : r.id === id).map(r => r.name))
    }
    const drop = async (source: typeof a, target: typeof a) => {
      const start = locate(source), end = locate(target)
      if (engine === 'webkit') {
        const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
        try {
          await start.dispatchEvent('dragstart', { dataTransfer })
          await frame()
          const point = await end.evaluate(el => {
            const rect = el.getBoundingClientRect()
            return { clientX: rect.x + 40, clientY: rect.y + 4 }
          })
          await end.dispatchEvent('dragover', { dataTransfer, ...point })
          await expect.poll(() => end.evaluate(el => !!el.closest('.drop-before')), { timeout: 1600 }).toBe(true)
          await end.dispatchEvent('drop', { dataTransfer, ...point })
          await start.dispatchEvent('dragend', { dataTransfer })
        } finally { await dataTransfer.dispose() }
      } else await start.dragTo(end, { targetPosition: { x: 40, y: 4 } })
      await frame()
    }
    const read = async () => {
      const reply = page.waitForResponse('**/client/state')
      f.hub.events.send('GUILD_CREATE', { id: guild, guild_id: guild })
      const snapshot = await (await reply).json()
      await frame()
      const saved = (snapshot.channels as typeof rows).filter(r => all.some(o => o.id === r.id))
      return saved
    }
    try {
      await rewriteState(page, s => {
        const demo = s.channels.find(r => r.type === 4 && r.guild_id === guild)!
        workstation = demo.id
        for (const r of rows) {
          if (r.type === 4) s.channels.push({ ...r, type: 4, parent_id: null })
          else s.channels.push({ ...r, type: 0 })
        }
        return s
      })
      await page.route('**/client/guilds/*/channels', async route => {
        const req = route.request()
        if (req.method() !== 'PATCH' || new URL(req.url()).pathname !== `/client/guilds/${guild}/channels`) return route.abort()
        const moves: Move[] = req.postDataJSON()
        const n = writes.push({ moves, released })
        const refused = n === 1 ? denied : refuseLast
        // The hub decides which rows changed during validation, before
        // writing any of them. Unchanged rows are omitted from its reply.
        const changes = moves.filter(m => rows.some(r => r.id === m.id && r.position !== m.position))
        if (n === 1 && !late) await gate.promise
        if (n === 1 && lost && step.endsWith('before')) return route.abort('failed')
        const channels: typeof rows = []
        if (!refused) for (const m of changes) {
          const r = rows.find(x => x.id === m.id)
          if (!r) continue
          r.position = m.position
          channels.push({ ...r })
        }
        if (n === 1) await gate.promise
        if (n === 1 && lost) return route.abort('failed')
        if (refused) return route.fulfill({ status: 403, json: { error: 'Order refused' } })
        if (step === 'up missing') channels.pop()
        if (step === 'up invalid') channels[0]!.position += 4
        await route.fulfill({ json: { channels } })
      })
      await f.go(page, `#/c/${f.demo.website.id}`)
      if (firstDrag) await drop(c, a)
      else {
        await open()
        if (step === 'down alone') await press(b, 'down')
        else await press(c)
      }
      await expect.poll(() => writes.length, { timeout: 2000 }).toBe(1)
      if (lastDrag || step.includes('reopen')) await close()
      if (firstDrag || step.includes('reopen')) await open()
      if (!single) {
        if (lastDrag) await drop(disjoint ? others[2]! : d, disjoint ? others[0]! : b)
        // At the top from the drop on, before the hub has answered: nothing above it to change places with.
        else if (edge) await expect.poll(() => button(`Move ${c.name} up`).isDisabled(), { timeout: 1600 }).toBe(true)
        else await press(disjoint ? others[2]! : !firstDrag ? c : b)
        if (disjoint) await expect.poll(() => writes.length, { timeout: 1800 }).toBe(2)
        else expect.soft(writes).toHaveLength(1)
      }
      if (refresh) await read()
      if (moved) {
        live(b).parent_id = categories[1]!.id
        live(b).position = 3
        await read()
      }
      if (shifted) {
        // The first move will be refused. B has a different neighbour now.
        ;[a, d, b, c].forEach((r, i) => { live(r).position = offset + i })
        await read()
      }
      if (stale) {
        const saved = structuredClone(rows)
        if (step.endsWith('replace')) rows = rows.filter(r => r.id !== d.id)
        else live(b).permissions = '66560'
        await read()
        rows = saved
        await read()
      }
      const done = lost ? page.waitForEvent('requestfailed', r => r.method() === 'PATCH') :
        page.waitForResponse(r => r.request().method() === 'PATCH').then(r => r.finished())
      released = true
      gate.resolve()
      await done
      const count = single || lost || stale || edge || moved ? 1 : 2
      if (count === 2) await expect.poll(() => writes.length, { timeout: 1800 }).toBe(2)
      await frame()
      await frame()
      const shown = await order()
      const shownList = await settingsOrder()
      const error = await layer.getByText('Order refused', { exact: true }).isVisible()
      const fresh = await read()
      const positions = (list: typeof rows) => list.map(r => fresh.find(x => x.id === r.id)?.position)
      const original = [a, b, c, d], up = [a, c, b, d], drag = [c, a, b, d]
      const initial = firstDrag ? drag : up
      const wanted = moved ? [a, c, d, b] : stale || step === 'up refused' || step === 'button refused disjoint' || step.endsWith('lost before') ? original :
        shifted ? [a, b, d, c] : denied ? firstDrag ? [b, a, c, d] : [a, d, b, c] :
        count === 1 || disjoint || refuseLast ? initial : lastDrag ? [a, c, d, b] : firstDrag ? [c, b, a, d] : drag
      if (!lost) {
        const expected = (step === 'up missing' || step === 'up invalid' ? original : wanted).map(r => r.name)
        expect.soft(shown).toEqual(expected)
        if (!lastDrag) expect.soft(shownList).toEqual(expected)
      }
      expect.soft(positions(wanted)).toEqual(moved ? [0, 2, 3, 3] : [offset, offset + 1, offset + 2, offset + 3])
      expect.soft(await order()).toEqual(wanted.map(r => r.name))
      if (!lastDrag) expect.soft(await settingsOrder()).toEqual(wanted.map(r => r.name))
      expect.soft(writes).toHaveLength(count)
      const batch = (list: typeof rows, full: boolean, prior: typeof rows, start = offset) => [
        ...(full && start ? [{ id: workstation, position: 0 }] : []),
        ...list.flatMap((r, i) => full || prior[i] !== r ? [{ id: r.id, position: start + i }] : []),
      ]
      expect.soft(writes[0]!.moves).toEqual(batch(initial, !firstDrag, original))
      if (count === 2) {
        const next = disjoint ? lastDrag ? [others[2]!, others[0]!, others[1]!] : [others[0]!, others[2]!, others[1]!] :
          refuseLast ? lastDrag ? [a, c, d, b] : firstDrag ? [c, b, a, d] : drag : wanted
        expect.soft(writes[1]!.released).toBe(!disjoint)
        expect.soft(writes[1]!.moves).toEqual(batch(next, !lastDrag, disjoint ? others : denied ? original : initial, disjoint ? 0 : offset))
        if (disjoint) expect(positions(next)).toEqual([0, 1, 2])
      }
      if (step === 'up refused' || step === 'button refused disjoint' || (refuseLast && !lastDrag)) expect.soft(error).toBe(true)
      if (stale) expect.soft(error).toBe(false)
      if (lost) {
        // Neither the full read nor re-entry authorises the blocked action.
        // A different, deliberate step must start from confirmed positions.
        if (!lastDrag) await close()
        await open()
        await read()
        expect(writes).toHaveLength(1)
        const explicit = [wanted[0]!, wanted[1]!, d, wanted[2]!]
        const reply = page.waitForResponse(r => r.request().method() === 'PATCH')
        await press(d)
        await (await reply).finished()
        await frame()
        expect(writes).toHaveLength(2)
        expect(writes[1]!.moves).toEqual(batch(explicit, true, wanted))
        expect(await settingsOrder()).toEqual(explicit.map(r => r.name))
        const confirmed = await read()
        expect(explicit.map(r => confirmed.find(s => s.id === r.id)?.position)).toEqual([offset, offset + 1, offset + 2, offset + 3])
      }
    } finally {
      gate.resolve()
      await page.unrouteAll({ behavior: 'wait' })
      await page.context().close()
    }
  }, 20_000)
}

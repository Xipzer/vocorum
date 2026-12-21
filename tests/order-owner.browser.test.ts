import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const cases = [
  'normal', 'normal refused', 'refresh', 'refresh refused', 'rename', 'viewer', 'viewer refused',
  'access', 'access refused', 'snapshot', 'snapshot refused', 'replace', 'replace refused',
  'sibling', 'sibling refused', 'sibling grant', 'sibling grant refused',
  'overlap', 'overlap reply', 'overlap refused', 'overlap lost', 'overlap lost before', 'independent',
]
for (const category of [true, false]) for (const step of category ? cases : [...cases, 'cross list', 'cross list reply']) {
  const label = `${category ? 'category' : 'channel'} ${step}`
  test.skipIf(!behaviour)(`order owner: ${label}`, async () => {
    const page = await f.page('desktop', { theme: category ? 'vocorum' : 'dark' })
    page.setDefaultTimeout(4000)
    const guild = f.demo.website.guildId
    const make = (name: string, position: number, parent_id: string | null = null) => ({
      id: snowflake(), name, position, guild_id: guild, parent_id, permissions: '8', permission_overwrites: [],
      type: parent_id ? 0 as const : 4 as const,
    })
    // The demo workstation is the first category.
    const offset = category ? 1 : 0
    const one = make('Acorn', 1), two = make('Beech', 2), three = make('Cedar', 3)
    const first = [one, two, three]
    const second = ['Apricot', 'Berry', 'Cherry'].map((name, i) => make(name, i, one.id))
    const other = ['Dill', 'Endive', 'Fennel'].map((name, i) => make(name, i, two.id))
    const group = category ? first : second
    const [a, b, c] = [group[0]!, group[1]!, group[2]!]
    const original = [...first, ...second, ...other, make('Grape', 0, three.id)]
    let rows = structuredClone(original)
    const viewer = snowflake()
    const refused = step.endsWith('refused'), lost = step.includes('lost')
    const cross = step.startsWith('cross list')
    const overlap = step.startsWith('overlap') || cross, independent = step === 'independent'
    const change = step.replace(' refused', '')
    const successor = ['viewer', 'access', 'snapshot', 'replace', 'sibling', 'sibling grant'].includes(change)
    let replaced = false, released = false
    const gate = Promise.withResolvers<void>()
    type Move = { id: string; position: number; parent_id?: string | null }
    const writes: { moves: Move[]; released: boolean }[] = []
    const row = (id: string) => rows.find(r => r.id === id)!
    const frame = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const locate = (r: typeof a) => r.type === 4
      ? page.locator('.sidebar .category-name').filter({ hasText: r.name })
      : page.locator(`.sidebar [data-nav="${r.id}"]`)
    const order = async (items = group) => {
      const labels = await page.locator('.sidebar .category-name, .sidebar [data-nav]').evaluateAll(els => els.map(e => [e.getAttribute('data-nav'), e.textContent?.trim()]))
      return labels.flatMap(([id, text]) => items.filter(r => r.type === 4 ? !id && text?.includes(r.name) : r.id === id).map(r => r.name))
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
    const refresh = async (event = 'GUILD_CREATE') => {
      const reply = page.waitForResponse('**/client/state')
      f.hub.events.send(event, { id: guild, guild_id: guild })
      const snapshot = await (await reply).json()
      await frame()
      const saved = (snapshot.channels as typeof rows).filter(r => original.some(o => o.id === r.id))
      return saved
    }
    const path = `/client/guilds/${guild}/channels`
    const feedback = page.getByText('Order refused', { exact: true })
    try {
      await rewriteState(page, s => {
        if (replaced) {
          s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: viewer, global_name: 'Next' })
          s.me.id = viewer
        }
        for (const r of rows) {
          if (r.type === 4) s.channels.push({ ...r, type: 4, parent_id: null })
          else s.channels.push({ ...r, type: 0 })
        }
        return s
      })
      await page.route('**/client/guilds/*/channels', async route => {
        const req = route.request()
        if (req.method() !== 'PATCH' || new URL(req.url()).pathname !== path) return route.abort()
        const moves: Move[] = req.postDataJSON()
        const n = writes.push({ moves, released })
        if (n === 1 && !successor && !step.endsWith('reply') && !independent) await gate.promise
        if (n === 1 && lost && step.endsWith('before')) return route.abort('failed')
        const channels: typeof rows = []
        if (n !== 1 || !refused) {
          for (const m of moves) {
            const live = row(m.id)
            if (!live || (live.position === m.position && (m.parent_id === undefined || live.parent_id === m.parent_id))) continue
            live.position = m.position
            if (m.parent_id !== undefined) live.parent_id = m.parent_id
            channels.push({ ...live })
          }
        }
        if (n === 1) await gate.promise
        if (n === 1 && lost) return route.abort('failed')
        if (n === 1 && refused) return route.fulfill({ status: 403, json: { error: 'Order refused' } })
        await route.fulfill({ json: { channels } })
      })
      await f.go(page, `#/c/${f.demo.website.id}`)
      await locate(c).waitFor()
      expect(await order()).toEqual([a.name, b.name, c.name])
      await drop(c, a)
      await expect.poll(() => writes.length, { timeout: 1800 }).toBe(1)
      if (successor) {
        // A fresh authoritative list supersedes the held receipt, with the
        // same ids, parent and positions as when the gesture began.
        rows = structuredClone(original)
        if (change === 'viewer') {
          replaced = true
          await refresh()
          // Refusals render inside a chat. Keep one open for the new viewer
          // so a stale notice cannot pass simply because its host is absent.
          const chat = page.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`)
          await chat.click()
          await page.locator('section.chat .chat-foot').first().waitFor({ state: 'attached' })
          await frame()
        } else if (change === 'replace' || change === 'sibling') {
          rows = change === 'replace' ? [] : rows.filter(r => r.id !== b.id)
          await refresh()
          await locate(change === 'replace' ? c : b).waitFor({ state: 'detached' })
          rows = structuredClone(original)
          row(b.id).name += ' new'
          await refresh()
        } else {
          const affected = change === 'sibling grant' ? b : c
          const event = change === 'access' ? 'ACCESS_CHANGED' : 'GUILD_CREATE'
          row(affected.id).permissions = '66560'
          await refresh(event)
          row(affected.id).permissions = '8'
          await refresh(event)
        }
      } else if (change === 'refresh' || change === 'rename') {
        if (change === 'rename') row(b.id).name += ' renamed'
        await refresh()
      } else if (overlap) await drop(b, cross ? other[0]! : a)
      else if (independent) {
        await drop(other[2]!, other[0]!)
        await expect.poll(() => writes.length, { timeout: 1800 }).toBe(2)
      }
      const done = lost ? page.waitForEvent('requestfailed', r => r.method() === 'PATCH') :
        page.waitForResponse(r => r.request().method() === 'PATCH').then(r => r.finished())
      released = true
      gate.resolve()
      await done
      if (overlap && !lost) await expect.poll(() => writes.length, { timeout: 1800 }).toBe(2)
      await frame()
      await frame()
      if (refused && !successor) await feedback.waitFor()
      const shown = await order(), error = await feedback.isVisible()
      const fresh = await refresh()
      const positions = (items: typeof rows) => items.map(r => fresh.find(x => x.id === r.id)?.position)
      const expected = successor || (refused && !overlap) || step.endsWith('before') ? [a, b, c] : cross ? [c, a, b] :
        overlap && !lost ? refused ? [b, a, c] : [c, b, a] : [c, a, b]
      if (!lost) expect.soft(shown).toEqual(expected.map(r => r.name))
      // A refusal on the first source belongs to this viewer until
      // the viewer, grant or any participating row is replaced.
      expect.soft(error).toBe(refused && !successor)
      expect.soft(positions(expected)).toEqual(cross ? [0, 1, 0] : [offset, offset + 1, offset + 2])
      expect.soft(await order()).toEqual(expected.map(r => r.name))
      expect.soft(writes.length).toBe((overlap && !lost) || independent ? 2 : 1)
      expect.soft(writes[0]!.moves).toEqual([c, a, b].map((r, i) => ({ id: r.id, position: offset + i })))
      if (independent) expect(positions(other)).toEqual([1, 2, 0])
      if (overlap && !lost) {
        expect.soft(writes[1]!.released).toBe(true)
        if (cross) {
          expect.soft(writes[1]!.moves).toEqual([b, ...other].map((r, position) => ({ id: r.id, position, ...(r === b && { parent_id: two.id }) })))
          expect.soft(positions(other)).toEqual([1, 2, 3])
          expect.soft(fresh.find(r => r.id === b.id)?.parent_id).toBe(two.id)
        } else expect.soft(writes[1]!.moves).toEqual([b, a].map((r, i) => ({ id: r.id, position: offset + i + (refused ? 0 : 1) })))
      }
    } finally {
      gate.resolve()
      await page.unrouteAll({ behavior: 'wait' })
      await page.context().close()
    }
  }, 20_000)
}

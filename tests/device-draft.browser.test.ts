import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

// A refused account draft is already parked before the list editor opens.
// The list has its own Cancel. Only a confirmed replacement can retire A.
const cases = [
  'refused', 'wrong receipt', 'wrong state', 'cancel after refusal', 'viewer change',
  'confirmed', 'cancel before save', 'sibling', 'unchanged Enter',
  'same trimmed refused', 'same trimmed confirmed', 'return before refusal', 'return before success',
  'newer revision', 'newer same text', 'newer refused', 'newer whitespace',
  'close again before success', 'close again before refusal',
] as const
for (const step of cases) test.skipIf(!behaviour)(`device draft across editors: ${step}`, async () => {
  const p = await f.page('desktop', { theme: step.includes('refus') ? 'dark' : 'vocorum' })
  const layer = p.locator('.settings-layer')
  const field = p.getByRole('textbox', { name: 'Device name', exact: true })
  const row = layer.locator('.settings-field', { has: field })
  const alert = row.getByRole('alert')
  const save = row.getByRole('button', { name: 'Save', exact: true })
  const account = layer.locator('.settings-nav-item', { hasText: /^My Account$/ })
  const cancel = layer.locator('.settings-list-edit').getByRole('button', { name: 'Cancel' })
  const profile = layer.locator('.settings-profile-name')
  const open = async () => {
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await field.waitFor()
  }
  const close = async () => {
    await p.keyboard.press('Escape')
    await layer.waitFor({ state: 'detached' })
  }
  const frame = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const a = 'Account draft', b = step.startsWith('same trimmed') ? ` ${a} ` : 'List edit'
  const other = snowflake()
  const names = { desk: 'Desk', tablet: 'Tablet' }
  const sibling = step === 'sibling', target = sibling ? 'tablet' : 'desk'
  const held = Promise.withResolvers<void>()
  const newer = step.startsWith('newer')
  const closeAgain = step.startsWith('close again')
  const early = newer || closeAgain || step.startsWith('return before')
  const queued = step === 'newer revision' || step === 'newer refused'
  const noSave = step === 'cancel before save' || step === 'unchanged Enter'
  const denied = ['refused', 'same trimmed refused', 'cancel after refusal', 'return before refusal', 'close again before refusal'].includes(step)
  const writes: unknown[] = []
  let replaced = false
  const patch = (name: string, id = 'desk') => [false, 'PATCH', `/client/devices/${id}`, { name }]
  const item = (id: keyof typeof names) => ({ id, name: names[id], current: id === 'desk', online: true, push: false, created_at: 100, last_seen_at: 100 })
  const record = async () => {
    await frame()
    return { value: await field.inputValue(), save: await save.count(), alerts: await alert.allInnerTexts() }
  }
  const handoff = async (away: boolean) => {
    replaced = away
    const read = p.waitForResponse('**/client/state')
    f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
    expect((await (await read).json()).device.name).toBe(away ? 'Visitor' : names.desk)
    await layer.waitFor({ state: 'detached' })
    await open()
  }
  const release = async () => {
    const reply = p.waitForResponse(`**/client/devices/${target}`)
    held.resolve()
    await (await reply).finished()
    await frame()
  }
  try {
    await rewriteState(p, s => {
      if (replaced) {
        s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: other, global_name: 'Other viewer' })
        s.me.id = other
      }
      return { ...s, hub_owner: false, device: { id: 'desk', name: replaced ? 'Visitor' : names.desk } }
    })
    await p.route('**/client/devices', r => r.fulfill({ json: { devices: [item('desk'), item('tablet')] } }))
    await p.route('**/client/devices/*', async r => {
      const req = r.request(), path = new URL(req.url()).pathname
      const data = req.postDataJSON()
      const index = writes.push([replaced, req.method(), path, data])
      const id = path.split('/').pop() as keyof typeof names
      if (index === 2 && !noSave) await held.promise
      if (index === 1 || (index === 2 && denied) || (index === 3 && queued)) {
        return r.fulfill({ status: 403, json: { error: `Refused ${index}` } })
      }
      if (index === 2 && step === 'wrong receipt') return r.fulfill({ json: { devices: [{ ...item('tablet'), name: data.name }] } })
      if (index !== 2 || (step !== 'wrong state' && step !== 'viewer change')) names[id] = data.name
      await r.fulfill({ json: { devices: [{ ...item(id), name: data.name }] } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await open()
    await field.fill(a)
    await field.press('Enter')
    await alert.waitFor()
    expect((await record()).value).toBe(a)
    await close()
    await open()
    expect((await record()).value).toBe(a)
    expect(writes).toEqual([patch(a)])
    await layer.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
    await layer.locator('.settings-list-row').nth(sibling ? 1 : 0).getByRole('button', { name: 'Rename' }).click()
    expect(await field.inputValue()).toBe(names[target])
    await field.fill(step === 'unchanged Enter' ? ' Desk ' : b)
    const sent = [patch(a)]
    let expected = a, retry = true
    if (noSave) {
      if (step === 'unchanged Enter') await field.press('Enter')
      await cancel.click()
      await account.click()
    } else {
      await save.click()
      sent.push(patch(b.trim(), target))
      await expect.poll(() => writes).toEqual(sent)
      if (step === 'viewer change') {
        await handoff(true)
        expect((await record()).value).toBe('Visitor')
        await handoff(false)
        await release()
      } else if (early) {
        await account.click()
        expect((await record()).value).toBe(a)
        if (closeAgain) await close()
        if (newer) {
          expected = !queued ? ` ${b} ` : step === 'newer revision' ? ` ${a} ` : 'Newer account'
          await field.fill(expected)
          if (step === 'newer same text') {
            await handoff(true)
            await handoff(false)
          } else {
            if (queued) await field.press('Enter')
            await close()
          }
          expect(writes).toEqual(sent)
        }
        const third = queued ? p.waitForResponse(r => r.request().method() === 'PATCH' && r.status() === 403) : null
        const refreshAfter = !denied && (closeAgain || step === 'newer whitespace') ? p.waitForResponse('**/client/state') : null
        await release()
        if (refreshAfter) { await (await refreshAfter).finished(); await frame() }
        if (closeAgain || step === 'newer whitespace') await open()
        if (third) {
          sent.push(patch(expected.trim()))
          await (await third).finished()
          await frame()
          await open()
        } else if (!denied && !newer) {
          await profile.filter({ hasText: b }).waitFor()
          expected = b
          retry = false
        }
      } else {
        await release()
        if (denied || step === 'wrong receipt' || step === 'wrong state') {
          await alert.waitFor()
          expect((await record()).value).toBe(b)
          if (step === 'cancel after refusal') await cancel.click()
        } else {
          await field.waitFor({ state: 'detached' })
          if (!sibling) { expected = b.trim(); retry = false }
        }
        await account.click()
      }
    }
    const returned = await record()
    await close()
    await open()
    const untouched = await record()
    expect.soft(writes).toEqual(sent)
    for (const value of [returned, untouched]) {
      expect.soft(value.value).toBe(expected)
      expect.soft(value.save).toBe(retry ? 1 : 0)
      expect.soft(value.alerts).toEqual([])
    }
    if (retry && untouched.save && untouched.value === expected) {
      const state = p.waitForResponse('**/client/state')
      await save.click()
      await (await state).finished()
      await frame()
      expect(writes).toEqual([...sent, patch(expected.trim())])
      expect((await record()).save).toBe(0)
    }
    await close()
    names.desk = 'Later'
    const fresh = p.waitForResponse('**/client/state')
    f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
    await (await fresh).finished()
    await expect.poll(() => p.locator('.user-panel-me small').innerText()).toBe('Later')
    await open()
    expect((await record()).value).toBe('Later')
  } finally {
    held.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 30_000)

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { memberDevice, rewriteState } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, message: string, recipient: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const person = await memberDevice(f.hub, 'seedling')
  recipient = person.userId
  message = (await person.device.json(`/client/channels/${f.demo.kimaki.id}/messages`, { method: 'POST', json: { content: 'Garden notes' } })).id
}, 60_000)
afterAll(async () => { await f?.stop() })

for (const source of ['switcher', 'Message menu']) for (const success of [true, false]) {
  test.skipIf(!behaviour)(`${source}: a late DM ${success ? 'open' : 'refusal'} cannot follow a change of viewer`, async () => {
    const touch = source === 'Message menu'
    const p = await f.page(touch ? 'phone' : 'desktop', { theme: success ? 'dark' : 'vocorum' })
    const release = Promise.withResolvers<void>()
    try {
      const events = await pairedEvents(f, p)
      let second = false
      await rewriteState(p, state => second ? { ...state, me: { ...state.me, id: '909' }, hub_owner: false,
        users: state.users.map(u => u.id === state.me.id ? { ...u, id: '909', global_name: 'New reader' } : u) } : state)
      const attempts: string[] = []
      await p.route('**/client/dms', async r => {
        if (r.request().method() !== 'POST') return r.continue()
        attempts.push(r.request().postDataJSON().recipient_id)
        if (attempts.length === 2) await release.promise
        if (attempts.length === 2 && success) return r.fulfill({ json: { id: '303', type: 1, recipients: [{ id: recipient, username: 'seedling' }] } })
        await r.fulfill({ status: 503, json: { message: 'Unavailable' } })
      })
      const hash = `#/c/${f.demo.kimaki.id}`
      await f.go(p, hash)
      const choose = async () => {
        if (touch) {
          await holdRow(p.locator(`#m-${message} .markdown`).first())
          await p.locator('.sheet-item', { hasText: /^Message$/ }).tap()
        } else {
          await p.keyboard.press('Control+k')
          const input = p.locator('.switcher input:focus')
          await input.fill('seedling')
          await p.getByRole('option', { name: /seedling/ }).waitFor()
          await input.press('Enter')
        }
      }
      const error = p.getByRole('alert').filter({ hasText: 'Could not open the conversation' })
      await choose()
      await error.waitFor()
      expect(attempts).toEqual([recipient])
      await choose()
      await expect.poll(() => attempts).toEqual([recipient, recipient])
      await error.waitFor({ state: 'detached' })
      second = true
      await events.send(JSON.stringify({ t: 'ACCESS_CHANGED', d: { guild_id: f.demo.kimaki.guildId } }))
      await p.waitForFunction(() => location.hash === '#/channels')
      await p.evaluate(h => { location.hash = h }, hash)
      const draft = p.locator('.app > .chat .composer textarea').first()
      await draft.fill('For the next reader')
      const response = p.waitForResponse(r => r.url().endsWith('/client/dms') && r.request().method() === 'POST')
      release.resolve()
      await (await response).finished()
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      expect(await error.count()).toBe(0)
      expect(new URL(p.url()).hash).toBe(hash)
      expect(await draft.inputValue()).toBe('For the next reader')
      expect(attempts).toEqual([recipient, recipient])
    } finally { release.resolve(); await p.context().close() }
  }, 45_000)
}

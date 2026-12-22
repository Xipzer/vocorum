import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const modes = ['unchanged', 'different', 'back', 'IME', 'cancelled IME', 'field', 'switch', 'return', 'retired', 'viewer', 'failed', 'wrong chat', 'stored edit']
for (const pick of [false, true]) for (const mode of pick ? [...modes, 'before pick'] : modes) {
  test.skipIf(!behaviour)(`schedule draft: ${pick ? 'picker' : 'quick'} ${mode}`, async () => {
    const p = await f.page('desktop', { theme: pick ? 'dark' : 'vocorum' })
    const channel = f.demo.kimaki.id, other = f.demo.website.id
    const box = p.locator('.composer textarea').first()
    const original = 'First draft', newer = 'Second draft'
    const held = Promise.withResolvers<void>()
    let messages = 0, errors = 0, replacement = false
    const requests: { channel_id: string; content: string }[] = []
    const settle = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    p.on('pageerror', () => errors++)
    try {
      if (mode === 'viewer') await rewriteState(p, s => {
        if (replacement) {
          s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: '991011', global_name: 'New viewer' })
          s.me.id = '991011'
        }
        return s
      })
      await p.route('**/client/channels/*/messages', r => {
        if (r.request().method() !== 'POST') return r.fallback()
        messages++
        return r.abort()
      })
      await p.route('**/client/schedules', async r => {
        if (r.request().method() !== 'POST') return r.fallback()
        const body = r.request().postDataJSON()
        requests.push(body)
        await held.promise
        if (mode === 'failed') return r.fulfill({ status: 403, json: { error: 'Schedule refused' } })
        await r.fulfill({ json: { id: '921', user_id: f.owner, kind: 'message', channel_id: mode === 'wrong chat' ? other : channel,
          content: body.content, message_id: null, flags: 0, delivery: null, cron: null, zone: null,
          status: 'pending', next_at: body.at, last_run_at: null, last_result: null, created_at: Date.now() } })
      })
      await f.go(p, `#/c/${channel}`)
      await box.fill(original)
      const owner = await p.evaluate(() => localStorage.getItem('input:active'))
      const key = `draft:${owner}:${channel}`
      const saved = (k = key) => p.evaluate(k => localStorage.getItem(k) ?? '', k)
      expect(await saved()).toBe(original)
      await p.getByRole('button', { name: 'Add to message' }).click()
      await p.getByRole('menuitem', { name: 'Schedule message' }).click()
      await p.getByRole('menuitem', { name: pick ? 'Pick a time' : /In 1 hour/ }).click()
      const change = async (value: string) => {
        // The dialog covers the composer. Simulate a field update while it is open.
        await box.evaluate((el, value) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }))
        }, value)
        await expect.poll(() => saved()).toBe(value)
      }
      if (mode === 'before pick') {
        await change(newer)
        await change(original)
      }
      if (pick) await p.getByRole('button', { name: 'Schedule', exact: true }).click()
      await expect.poll(() => requests.length).toBe(1)
      expect(requests[0]).toMatchObject({ channel_id: channel, content: original })
      if (mode === 'different' || mode === 'back') await change(newer)
      if (mode === 'back') await change(original)
      if (mode === 'field') await box.evaluate(el => { (el as HTMLTextAreaElement).value = 'Ahead of React' })
      if (mode === 'IME' || mode === 'cancelled IME') {
        await box.dispatchEvent('compositionstart', { data: '' })
        expect(await box.getAttribute('data-composing')).toBe('')
        if (mode === 'cancelled IME') await box.dispatchEvent('compositionend', { data: '' })
      }
      if (mode === 'switch' || mode === 'return') {
        await p.evaluate(id => { location.hash = `#/c/${id}` }, other)
        await p.getByPlaceholder('Message #website').waitFor()
        await box.fill(original)
        expect(await saved(`draft:${owner}:${other}`)).toBe(original)
        if (mode === 'return') {
          await p.evaluate(id => { location.hash = `#/c/${id}` }, channel)
          await p.getByPlaceholder('Message #kimaki').waitFor()
        }
      }
      if (mode === 'retired') await p.evaluate(() => localStorage.setItem('input:active', 'other'))
      if (mode === 'stored edit') await p.evaluate(({ key, newer }) => localStorage.setItem(key, newer), { key, newer })
      if (mode === 'viewer') {
        replacement = true
        f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
        await expect.poll(() => p.evaluate(() => localStorage.getItem('input:active'))).toMatch(/:991011$/)
        await settle()
        await p.evaluate(id => { location.hash = `#/c/${id}` }, channel)
        await box.fill(newer)
      }
      const response = p.waitForResponse(r => r.url().endsWith('/client/schedules') && r.request().method() === 'POST')
      held.resolve()
      await (await response).finished()
      if (!['wrong chat', 'failed', 'retired', 'viewer'].includes(mode)) await p.getByText(/^Message scheduled for /).first().waitFor()
      await settle()
      const notice = await p.getByText(/^Message scheduled for /).count()
      const visible = await box.inputValue(), disk = await saved()
      const composing = await box.getAttribute('data-composing')
      await p.reload()
      const reopened = await box.inputValue()
      const intended = mode === 'unchanged' ? '' : mode === 'different' || mode === 'stored edit' ? newer : original
      console.log('SCHEDULE', JSON.stringify({ engine, pick, mode, visible, disk, reopened, notice, errors, messages, posts: requests.length }))
      expect([messages, errors, requests.length]).toEqual([0, 0, 1])
      expect(disk).toBe(intended)
      if (mode !== 'field') expect(visible).toBe(mode === 'viewer' ? newer : mode === 'stored edit' ? original : intended)
      expect(reopened).toBe(mode === 'viewer' ? newer : intended)
      if (mode === 'IME') expect(composing).toBe('')
      if (['wrong chat', 'failed', 'retired', 'viewer'].includes(mode)) expect(notice).toBe(0)
    } finally {
      held.resolve()
      await p.context().close()
    }
  })
}

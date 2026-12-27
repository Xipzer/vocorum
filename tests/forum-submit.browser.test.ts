import { snowflake } from '../src/config.ts'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold, type Size } from './fold-kit.ts'
import { shownText, shownTexts, wholeState } from './helpers.ts'

let f: Fold
const shots = process.env['FORUM_PAIRS']
const title = 'A draft for review', body = 'Keep both tags\n  and this indentation.'
const send = '3072', manage = String((1n << 34n) | 3072n)
const created = snowflake()
const submission = { name: title, content: body, applied_tags: ['301', '302'] }
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const sizes: Size[] = shots ? ['desktop', 'phone', { width: 834, height: 1194 }] : ['phone']
for (const theme of shots ? ['vocorum', 'dark'] : ['vocorum']) for (const size of sizes) {
  const label = `${theme} ${typeof size === 'string' ? size : 'tablet'}`
  async function scene(initiallyModerated = false) {
    const p = await f.page(size, { theme }, { windows: size === 'desktop', ios: size !== 'desktop', touch: size !== 'desktop' })
    const { id, guildId } = f.demo.website
    const calls: unknown[] = [], errors: string[] = []
    const first = Promise.withResolvers<boolean>(), stateGate = Promise.withResolvers<void>()
    let grant: string | undefined = initiallyModerated ? manage : send
    let moderated = initiallyModerated, second = false, hold = false, version = 0
    const stateHeld = Promise.withResolvers<void>()
    const form = p.locator('.forum-new'), post = form.getByRole('button', { name: 'Post', exact: true })
    const name = form.getByLabel('Post title'), text = form.getByLabel('First message')
    const tag = (name: string) => form.getByRole('button', { name, exact: true })
    const selected = () => shownTexts(form.locator('.forum-tag[aria-pressed=true]'))
    const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    p.on('pageerror', e => errors.push(e.message))
    await p.route('**/client/state', async route => {
      const response = await wholeState(route), state = await response.json()
      if (!state.channels || !state.me) return route.fulfill({ response })
      if (hold) { stateHeld.resolve(); await stateGate.promise }
      const channel = state.channels.find((c: { id: string }) => c.id === id)
      Object.assign(channel, { type: 15, name: `Forum ${version}`, permissions: grant, available_tags: [
        { id: '301', name: 'Ideas', moderated }, { id: '302', name: 'Docs', moderated: false },
        { id: '303', name: 'Staff', moderated: true },
      ] })
      if (second) {
        const user = state.users.find((u: { id: string }) => u.id === state.me.id)
        state.me.id = '909'; state.hub_owner = false
        Object.assign(user, { id: '909', global_name: 'Second reader' })
      }
      await route.fulfill({ response, json: state })
    })
    // Both refusal and success are synthetic. No submission reaches the hub.
    await p.route('**/client/channels/*/threads', async route => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: [] })
      expect(new URL(route.request().url()).pathname).toBe(`/client/channels/${id}/threads`)
      const { attempt, ...payload } = route.request().postDataJSON()
      expect(attempt).toEqual(expect.any(String))
      calls.push(payload)
      if (calls.length === 1 && !(await first.promise)) return route.fulfill({ status: 403, json: { error: 'Forum refused this submission' } })
      return route.fulfill({ json: { thread: { id: created, type: 11, name: payload.name, parent_id: id, guild_id: guildId,
        applied_tags: payload.applied_tags, permissions: send, message_count: 1 }, message: { id: created, content: payload.content } } })
    })
    await p.route(`**/client/channels/${created}/**`, r => r.fulfill({ json: { messages: [], hasMore: false } }))
    const open = async () => {
      await f.go(p, `#/c/${id}`)
      await p.getByRole('button', { name: 'New post' }).click()
      await name.fill(title); await text.fill(body)
      // The same in each engine: Firefox made the title one line high.
      expect([(await name.boundingBox())!.height, (await text.boundingBox())!.height]).toEqual([53, 71])
      await tag('Ideas').click(); await tag('Docs').click()
      expect(await selected()).toEqual(['Ideas', 'Docs'])
      await post.click()
      await expect.poll(() => calls.length).toBe(1)
      expect(calls).toEqual([submission])
    }
    const refresh = async (permissions: string | undefined, restricted: boolean, switchAccount = false, held = false) => {
      grant = permissions; moderated = restricted; second = switchAccount; hold = held; version++
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId })
      await f.hub.events.flush()
      if (held) return stateHeld.promise
      if (second) {
        await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/channels')
        await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
      }
      await updated()
    }
    const updated = async () => {
      await expect.poll(() => shownText(p.locator('.forum .title-text'))).toBe(`Forum ${version}`)
      await settle()
    }
    const answer = async (success: boolean) => {
      const response = p.waitForResponse(r => r.url().endsWith(`/${id}/threads`))
      first.resolve(success); await (await response).finished(); await settle()
    }
    const retained = async () => {
      expect(await name.inputValue()).toBe(title)
      expect(await text.inputValue()).toBe(body)
      expect(await p.locator('.forum-post-title').filter({ hasText: title }).count()).toBe(0)
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${id}`)
      expect(calls).toEqual([submission])
    }
    const shot = async (step: string) => {
      if (!shots) return
      const base = path.join(shots, `${step}-${theme}-${p.viewportSize()!.width}`)
      await p.screenshot({ path: `${base}.png` })
      fs.writeFileSync(`${base}.json`, JSON.stringify({ calls, selected: await selected(), disabled: await post.isDisabled(),
        staleCards: await p.locator('.forum-post-title').filter({ hasText: title }).count(), errors }))
    }
    const retry = async (ids: string[]) => {
      expect(await post.isEnabled()).toBe(true)
      await post.click()
      await expect.poll(() => calls.length).toBe(2)
      await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${created}`)
      expect(calls).toEqual([submission, { ...submission, applied_tags: ids }])
      expect(errors).toEqual([])
    }
    const close = async () => { first.resolve(false); stateGate.resolve(); await p.context().close() }
    return { p, form, post, name, text, tag, selected, open, refresh, answer, retained, shot, retry, close,
      resume: async () => { hold = false; stateGate.resolve(); await updated() } }
  }

  for (const change of ['moderated', 'manager', 'posting', 'unknown']) test.skipIf(!behaviour)(`forum keeps the requested tags through ${change} eligibility and refusal: ${label}`, async () => {
    const s = await scene(change === 'manager')
    try {
      await s.open()
      const restricted = change === 'moderated' || change === 'manager'
      await s.refresh(change === 'unknown' ? undefined : change === 'posting' ? '1024' : send, restricted, false, change === 'posting')
      await s.answer(false)
      await s.form.getByText('Forum refused this submission').waitFor()
      if (change === 'posting') {
        await s.shot('pending-grant')
        expect.soft(await s.post.isDisabled()).toBe(true)
        expect(await s.selected()).toEqual(['Ideas', 'Docs'])
        expect(await s.tag('Ideas').isDisabled()).toBe(true)
        await s.resume()
      }
      await s.shot(`${change}-refused`)
      await s.retained()
      expect.soft(await s.post.isDisabled()).toBe(true)
      if (restricted) {
        expect.soft(await s.form.innerText()).toContain('Ideas')
        expect(await s.tag('Staff').count()).toBe(0)
      }
      if (change === 'unknown') expect.soft(await s.tag('Staff').count()).toBe(0)
      await s.refresh(restricted ? manage : send, restricted)
      await s.retained()
      await s.shot(`${change}-review`)
      expect.soft(await s.selected()).toEqual(['Ideas', 'Docs'])
      await s.retry(['301', '302'])
    } finally { await s.close() }
  })

  test.skipIf(!behaviour)(`only explicit removal permits forum retry with fewer tags: ${label}`, async () => {
    const s = await scene()
    try {
      await s.open(); await s.refresh(send, true); await s.answer(false)
      await s.form.getByText('Forum refused this submission').waitFor()
      await s.shot('remove-restricted')
      expect(await s.post.isDisabled()).toBe(true)
      await s.tag('Remove Ideas').click()
      await s.retained()
      expect(await s.selected()).toEqual(['Docs'])
      await s.retry(['302'])
    } finally { await s.close() }
  })

  for (const success of [true, false]) test.skipIf(!behaviour)(`a late forum ${success ? 'receipt' : 'refusal'} cannot cross an account change: ${label}`, async () => {
    const s = await scene()
    try {
      await s.open(); await s.refresh(send, false, true)
      await s.p.getByRole('button', { name: 'New post' }).click()
      expect(await s.name.inputValue()).toBe('')
      expect(await s.text.inputValue()).toBe('')
      expect(await s.selected()).toEqual([])
      await s.name.fill('Second draft'); await s.text.fill('Only for this reader'); await s.tag('Docs').click()
      await s.answer(success)
      await s.shot(success ? 'account-receipt' : 'account-refusal')
      expect(await s.name.inputValue()).toBe('Second draft')
      expect(await s.text.inputValue()).toBe('Only for this reader')
      expect(await s.selected()).toEqual(['Docs'])
      expect(await s.p.getByText('Forum refused this submission').count()).toBe(0)
      expect(await s.p.locator('.forum-post-title').filter({ hasText: title }).count()).toBe(0)
    } finally { await s.close() }
  })
}

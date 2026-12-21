import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'
import type { FrameLocator } from 'playwright-core'
import { behaviour, engine, startFold, webDir, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState, waitFor } from './helpers.ts'

const enabled = behaviour && fs.existsSync(path.join(webDir, 'workspace-kit/manifest.json'))
let f: Fold
beforeAll(async () => { if (enabled) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function fixture(size: 'desktop' | 'phone') {
  const thread = await f.demo.kimaki.threads.create({ name: 'Workspace review' })
  await thread.send('Review the plan.')
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.machine)
  const url = `${f.hub.localUrl}/hub/workspace/${thread.id}/items/plan`
  const headers = { authorization: `Bot ${f.demo.credential}` }
  const publish = async (question: string) => {
    const body = { id: 'review', title: 'Review plan', sections: [{ title: 'Questions', items: [{ id: 'note', title: question, free: true }] }] }
    const r = await fetch(url, { method: 'PUT', headers: { ...headers, 'content-type': 'application/json', 'x-ws-kind': 'briefing' }, body: JSON.stringify(body) })
    if (!r.ok) throw Error(`Publish: ${r.status}`)
    return (await r.json() as { v: number }).v
  }
  const p = await f.page(size, { theme: size === 'desktop' ? 'vocorum' : 'dark' })
  if (engine === 'webkit') await pairedEvents(f, p)
  await p.route('**/kit/**', r => r.continue())
  const pop = p.locator('.workspace-pop')
  const page = p.frameLocator('.wsp-frame')
  const note = page.locator('.vk-brief-item textarea')
  const send = page.getByRole('button', { name: 'Send all answers' })
  const attachment = async () => (await pop.getByRole('link', { name: 'Download' }).getAttribute('href'))?.match(/\/attachments\/(\d+)\//)?.[1]
  return { p, pop, page, note, send, attachment, publish, thread,
    open: (target = 'plan') => f.go(p, `#/c/${thread.id}?w=${target}`),
    remove: () => fetch(url, { method: 'DELETE', headers }),
    refresh: () => f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId }),
    list: `**/client/threads/${thread.id}/workspace`, actions: `**/client/threads/${thread.id}/workspace/plan/actions` }
}

test.skipIf(!enabled)('a late answer to a closed Briefing cannot mark its replacement sent or erase its draft', async () => {
  const { p, pop, page, note, send, attachment, open, publish, remove, actions } = await fixture('desktop')
  const release = Promise.withResolvers<void>()
  try {
    expect(await publish('First question')).toBe(1)
    await open()
    await note.fill('Original draft')
    const previous = await attachment()
    expect(previous).toBeTruthy()
    await p.route(actions, async r => {
      await release.promise
      await r.fulfill({ json: { result: 'done', sent: { v: 1, user_id: f.owner, at: new Date().toISOString(), picks: { note: { text: 'Original draft' } } } } })
    }, { times: 1 })
    const old = p.waitForRequest(actions)
    await send.click()
    expect((await old).postDataJSON()).toMatchObject({ name: 'briefing', attachment: previous, v: 1 })
    expect((await remove()).ok).toBe(true)
    await pop.locator('.wsp-empty').waitFor()
    expect(await publish('Replacement question')).toBe(1)
    await page.getByText('Replacement question').waitFor()
    const current = await attachment()
    expect(current).toBeTruthy()
    expect(current).not.toBe(previous)
    expect(await note.inputValue()).toBe('')
    await note.fill('New draft')
    await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(v => v.includes('New draft')))).toBe(true)
    const reply = p.waitForResponse(actions)
    release.resolve()
    await (await reply).finished()
    await pop.getByRole('button', { name: 'Reload the page' }).click()
    await expect.poll(() => note.inputValue()).toBe('New draft')
    const sent = p.waitForRequest(actions)
    await send.click()
    expect((await sent).postDataJSON()).toMatchObject({ name: 'briefing', attachment: current, v: 1, data: { picks: { note: { text: 'New draft' } } } })
    await page.getByRole('button', { name: 'Sent', exact: true }).waitFor()
  } finally { release.resolve(); await p.context().close() }
}, 30_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!enabled)(`regrant: a replacement Briefing keeps pending answers and accepts its first deliberate send, ${size}`, async () => {
  const { p, page, note, send, attachment, open, publish, actions, thread, refresh } = await fixture(size)
  const release = Promise.withResolvers<void>()
  let writable = true
  const posts: unknown[] = []
  try {
    // Both actions are inside the old page's one-second repeat window.
    await p.clock.setFixedTime(new Date())
    await rewriteState(p, s => ({ ...s, threads: s.threads.map(t => writable || t.id !== thread.id ? t : { ...t, permissions: String(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY) }) }))
    const allow = async (on: boolean) => {
      writable = on
      const state = p.waitForResponse('**/client/state')
      refresh()
      await (await state).finished()
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    }
    await p.route(actions, async r => {
      const body = r.request().postDataJSON()
      posts.push([r.request().method(), body.name, body.v, body.attachment, body.data.picks.note.text])
      if (posts.length === 1) await release.promise
      await r.fulfill({ json: { result: 'done', sent: { v: body.v, user_id: f.owner, at: new Date().toISOString(), picks: body.data.picks } } })
    })
    await publish('First review')
    await open()
    await note.fill('Original answer')
    const first = await attachment()
    await send.click()
    await expect.poll(() => posts).toEqual([['POST', 'briefing', 1, first, 'Original answer']])
    await allow(false)
    expect(await publish('Second review')).toBe(2)
    await page.getByRole('heading', { name: 'Second review' }).waitFor()
    const second = await attachment()
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
    // Send cancels the kit's deferred save. The last edit must still survive.
    await note.evaluate((el: HTMLTextAreaElement) => {
      el.value = 'Pending replacement'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      Array.from(document.querySelectorAll<HTMLButtonElement>('.vk-brief-bar button')).find(b => b.textContent?.includes('Send all answers'))!.click()
    })
    await page.getByText(/You cannot send answers here/).waitFor()
    const kept = () => p.evaluate(() => Object.values(localStorage).filter(v => v.includes('Pending replacement')).length)
    expect.soft(await kept()).toBe(1)
    await allow(true)
    const oldReply = p.waitForResponse(actions)
    release.resolve()
    await (await oldReply).finished()
    expect(await note.inputValue()).toBe('Pending replacement')
    expect(await send.isEnabled()).toBe(true)
    expect.soft(await kept()).toBe(1)
    expect(posts).toHaveLength(1)
    await send.click()
    await expect.poll(() => posts, { timeout: 2000 }).toEqual([['POST', 'briefing', 1, first, 'Original answer'], ['POST', 'briefing', 2, second, 'Pending replacement']])
    await page.getByRole('button', { name: 'Sent', exact: true }).waitFor()
    expect(await kept()).toBe(0)
  } finally { release.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!enabled)('access loss clears an open item menu and reopening retries the same Workspace', async () => {
  const { p, pop, note, open, publish, refresh, list } = await fixture('phone')
  try {
    await publish('Keep this answer')
    await open()
    await note.fill('Recovered draft')
    await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(v => v.includes('Recovered draft')))).toBe(true)
    const refreshAs = async (status: number) => {
      await p.route(list, r => r.fulfill({ status }), { times: 1 })
      const read = p.waitForResponse(list)
      refresh()
      expect((await read).status()).toBe(status)
    }
    await refreshAs(503)
    expect(await note.inputValue()).toBe('Recovered draft')
    await pop.locator('.wsp-title').tap()
    const row = p.locator('.sheet-item', { hasText: 'Review plan' })
    await row.waitFor()
    await refreshAs(403)
    await pop.locator('.wsp-empty').waitFor()
    expect(await pop.locator('iframe').count()).toBe(0)
    expect(await row.count()).toBe(0)
    await p.keyboard.press('Escape')
    await pop.waitFor({ state: 'hidden' })
    await p.locator('.app > .chat .chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-item', { hasText: /^Workspace/ }).tap()
    await expect.poll(() => pop.locator('iframe').count()).toBe(1)
    await expect.poll(() => note.inputValue()).toBe('Recovered draft')
  } finally { await p.context().close() }
}, 30_000)

for (const change of ['account', 'device', 'hub'] as const) for (const detached of [false, true]) {
  test.skipIf(!enabled)(`retained Workspace: replacing the ${change} with the page ${detached ? 'detached' : 'expanded'} isolates unsent answers`, async () => {
    const { p, pop, note, thread, open, publish, refresh } = await fixture(detached ? 'desktop' : 'phone')
    // A field exists before the kit finishes restoring it. A ping sent after
    // the state request gets its reply only after the frame took that state.
    await p.addInitScript(() => addEventListener('message', event => {
      if (event.data?.method !== 'vocorum/briefing/state') return
      const frame = document.querySelector<HTMLIFrameElement>('.wsp-frame')
      if (!frame || frame.contentWindow !== event.source) return
      const id = `restore-${Math.random()}`
      addEventListener('message', function back(reply) {
        if (reply.source !== frame.contentWindow || reply.data?.id !== id) return
        removeEventListener('message', back)
        frame.dataset.restored = ''
      })
      requestAnimationFrame(() => frame.contentWindow?.postMessage({ jsonrpc: '2.0', id, method: 'ping' }, '*'))
    }))
    const next = snowflake()
    let replaced = false
    await rewriteState(p, s => {
      if (replaced) s[change === 'account' ? 'me' : change === 'hub' ? 'bot' : 'device'].id = next
      return s
    })
    const changeTo = async (value: boolean) => {
      replaced = value
      const response = p.waitForResponse('**/client/state')
      refresh()
      await (await response).finished()
      await expect.poll(() => new URL(p.url()).hash.startsWith(`#/c/${thread.id}`)).toBe(false)
      await pop.waitFor({ state: 'detached' })
      await p.evaluate(id => { location.hash = `#/c/${id}?w=plan` }, thread.id)
      await pop.locator('.wsp-frame[data-restored]').waitFor()
    }
    try {
      await publish('Check the arrival time')
      await open()
      await pop.locator('.wsp-frame[data-restored]').waitFor()
      await note.fill('Original window')
      await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(v => v.includes('Original window')))).toBe(true)
      if (detached) {
        await pop.getByRole('button', { name: 'Close', exact: true }).click()
        await pop.waitFor({ state: 'detached' })
      } else {
        await pop.getByLabel('Full screen').tap()
        await expect.poll(() => pop.getAttribute('data-mode')).toBe('full')
      }
      await changeTo(true)
      expect.soft(await note.inputValue()).toBe('')
      await note.fill('New window')
      await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(v => v.includes('New window')))).toBe(true)
      await changeTo(false)
      expect(await note.inputValue()).toBe('Original window')
    } finally { await p.context().close() }
  }, 30_000)
}

test.skipIf(!enabled)('retained Workspace: loss of history hides private answers even when the page list refresh fails', async () => {
  const { p, pop, note, open, publish, thread, list, refresh } = await fixture('desktop')
  let history = true
  await rewriteState(p, s => ({ ...s, threads: s.threads.map(t => history || t.id !== thread.id ? t : { ...t, permissions: String(P.VIEW_CHANNEL) }) }))
  const check = async () => {
    const state = p.waitForResponse('**/client/state')
    const items = p.waitForResponse(list)
    refresh()
    await (await state).finished()
    await (await items).finished()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  try {
    await publish('Private review')
    await open()
    await note.fill('Still here')
    await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(v => v.includes('Still here')))).toBe(true)
    await pop.getByLabel('Full screen').click()
    await check()
    expect(await pop.getAttribute('data-mode')).toBe('full')
    expect(await note.inputValue()).toBe('Still here')
    await pop.locator('.wsp-title').click()
    await p.route(list, r => r.fulfill({ status: 503 }), { times: 1 })
    history = false
    await check()
    expect.soft(await p.locator('.sheet-item', { hasText: 'Review plan' }).count()).toBe(0)
    // VIEW_CHANNEL still allows the page. Only its answers require history.
    await note.waitFor()
    expect(await note.inputValue()).toBe('')
    expect(await pop.getAttribute('data-mode')).toBe('full')
    history = true
    await check()
    await expect.poll(() => note.inputValue()).toBe('Still here')
    expect(await pop.getAttribute('data-mode')).toBe('full')
  } finally { await p.context().close() }
}, 30_000)

function askPage(page: FrameLocator) {
  return page.locator('html').evaluate(() => new Promise<string>(resolve => {
    function hear(e: MessageEvent) {
      if (e.data?.id !== 'sample-action') return
      window.removeEventListener('message', hear)
      resolve(e.data.error?.message ?? 'ok')
    }
    window.addEventListener('message', hear)
    parent.postMessage({ jsonrpc: '2.0', id: 'sample-action', method: 'vocorum/action', params: { name: 'review' } }, '*')
  }))
}

test.skipIf(!enabled)('a page action needs current permission and the displayed immutable attachment', async () => {
  const { p, page, publish, thread, list, actions, open, attachment, refresh } = await fixture('desktop')
  try {
    await publish('Ready for review')
    let known = false, writable = false
    const readOnly = String(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY)
    await rewriteState(p, state => ({ ...state, threads: state.threads.map(t => t.id !== thread.id || writable ? t : { ...t, permissions: readOnly }) }))
    await p.route(list, async r => {
      const response = await r.fetch()
      const body = await response.json()
      if (!known) body.items[0].versions[0].url = '/unidentified'
      await r.fulfill({ response, json: body })
    })
    const posts: unknown[] = []
    await p.route(actions, r => { posts.push(r.request().postDataJSON()); return r.fulfill({ json: { result: 'done' } }) })
    const ask = () => askPage(page)
    await open()
    expect(await ask()).toBe('This page cannot send answers.')
    known = true
    const changed = p.waitForResponse('**/client/state')
    refresh()
    await (await changed).finished()
    await expect.poll(attachment).toBeTruthy()
    expect(await ask()).toBe('You cannot send answers here.')
    expect(posts).toEqual([])
    writable = true
    const restored = p.waitForResponse('**/client/state')
    refresh()
    await (await restored).finished()
    await p.locator('.app > .chat .composer textarea:enabled').waitFor()
    expect(await ask()).toBe('ok')
    expect(posts).toEqual([expect.objectContaining({ attachment: await attachment(), name: 'review', v: 1 })])
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!enabled)('a reopened Workspace cannot dispatch a cached action during a pending permission check', async () => {
  const { p, pop, page, note, send, open, publish, refresh, list, actions } = await fixture('desktop')
  const confirm = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  try {
    await publish('First page')
    await open()
    await page.getByText('First page').waitFor()
    await pop.getByRole('button', { name: 'Close', exact: true }).click()
    await pop.waitFor({ state: 'hidden' })
    const posts: unknown[] = []
    await p.route(actions, r => { posts.push(r.request().postDataJSON()); return r.fulfill({ json: { result: 'done' } }) })
    await p.route(list, async r => { await release.promise; await r.continue() })
    const reading = p.waitForRequest(list)
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await reading
    await page.getByText('First page').waitFor()
    expect(await askPage(page)).toContain('Workspace is refreshing')
    const loaded = p.waitForResponse(list)
    release.resolve()
    await (await loaded).finished()
    await p.route('**/client/state', async r => { await confirm.promise; await r.continue() }, { times: 1 })
    const checking = p.waitForRequest('**/client/state')
    refresh()
    await checking
    expect(await askPage(page)).toContain('Workspace is refreshing')
    await note.fill('Keep this pending answer')
    await send.click()
    await page.getByText(/Workspace is refreshing/).waitFor()
    expect(await p.evaluate(() => Object.values(localStorage).some(v => v.includes('Keep this pending answer')))).toBe(true)
    expect(posts).toEqual([])
    const ready = p.waitForResponse('**/client/state')
    confirm.resolve()
    await (await ready).finished()
    await expect.poll(() => askPage(page)).toBe('ok')
    expect(posts).toHaveLength(1)
  } finally { confirm.resolve(); release.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!enabled)('a previously open page cannot answer for the account now using another tab', async () => {
  const { p, page, note, send, open, publish, thread, actions } = await fixture('desktop')
  try {
    await publish('Original question')
    await open()
    await note.fill('Original draft')
    await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(v => v.includes('Original draft')))).toBe(true)
    const posts: unknown[] = []
    await p.route(actions, r => { posts.push(r.request().postDataJSON()); return r.fulfill({ status: 409 }) })
    const other = await p.context().newPage(), viewer = snowflake()
    await rewriteState(other, s => ({ ...s, me: { ...s.me, id: viewer } }))
    await f.go(other, `#/c/${thread.id}`)
    await expect.poll(() => p.evaluate(() => localStorage.getItem('input:active'))).toMatch(new RegExp(`:${viewer}$`))
    await p.bringToFront()
    await send.click()
    await askPage(page)
    expect(posts).toEqual([])
    expect(await note.inputValue()).toBe('Original draft')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!enabled)('a missing file from a previous account must not fall back to an answerable page with the same stem', async () => {
  const { p, pop, open, publish, thread } = await fixture('desktop')
  try {
    const original = await thread.send({ files: [{ attachment: Buffer.from('# Original document'), name: 'plan.md' }] })
    await open('plan.md@1')
    await pop.getByText('Original document').waitFor()
    const link = p.url()
    await p.goto('about:blank')
    await original.delete()
    await publish('Unrelated question')
    const viewer = snowflake()
    await rewriteState(p, s => ({ ...s, me: { ...s.me, id: viewer } }))
    await p.goto(link)
    await pop.locator('.wsp-title:enabled').waitFor()
    expect.soft(await pop.locator('.wsp-frame').count()).toBe(0)
    expect(new URL(p.url()).hash).toMatch(/plan\.md@1$/)
    await pop.locator('.wsp-title').click()
    await p.locator('.sheet-item', { hasText: 'Review plan' }).click()
    await p.frameLocator('.wsp-frame').getByText('Unrelated question').waitFor()
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!enabled)('desktop reopen falls back to this account’s preference on a bare thread route', async () => {
  const { p, pop, page, thread, publish } = await fixture('desktop')
  try {
    await publish('Shared question')
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await page.getByText('Shared question').waitFor()
    await pop.getByRole('button', { name: 'Close', exact: true }).click()
    await pop.waitFor({ state: 'hidden' })
    expect(new URL(p.url()).hash).toBe(`#/c/${thread.id}`)
    const viewer = snowflake()
    await p.evaluate(key => localStorage.setItem(key, 'open'), `board-open:${viewer}:${thread.id}`)
    await rewriteState(p, s => ({ ...s, me: { ...s.me, id: viewer } }))
    await p.reload()
    await p.locator('.app > .chat .composer textarea').waitFor()
    await expect.poll(() => pop.count(), { timeout: 1800 }).toBe(1)
    await page.getByText('Shared question').waitFor()
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!enabled)('a missing intermediate file never redirects an old answer target to a later Briefing', async () => {
  const { p, pop, page, note, send, attachment, publish, open, actions, list } = await fixture('desktop')
  try {
    for (const q of ['Original', 'Unavailable', 'Current']) await publish(q)
    // The hub omits missing attachments, keeping each surviving version number.
    await p.route(list, async r => {
      const response = await r.fetch()
      const body = await response.json()
      const item = body.items[0]
      item.versions = item.versions.filter((x: { v: number }) => x.v !== 2)
      await r.fulfill({ response, json: body })
    })
    await open('plan@2')
    await pop.locator('.wsp-title:enabled').waitFor()
    await pop.getByText('That version is no longer available.').waitFor()
    expect(await pop.locator('.wsp-frame').count()).toBe(0)
    await pop.locator('.wsp-title').click()
    await p.locator('.sheet-item', { hasText: 'Review plan' }).click()
    await page.getByText('Current', { exact: true }).waitFor()
    // Trimmed: WebKit's innerText puts line breaks around the label's buttons.
    expect((await pop.locator('.look-versions').innerText()).trim()).toBe('v3/3')
    expect(new URL(p.url()).hash).toMatch(/plan@3$/)
    await pop.getByRole('button', { name: 'Older version' }).click()
    await page.getByText('Original', { exact: true }).waitFor()
    expect(await note.isDisabled()).toBe(true)
    await pop.getByRole('button', { name: 'Newer version' }).click()
    await page.getByText('Current', { exact: true }).waitFor()
    const current = await attachment()
    await note.fill('Latest only')
    const posts: unknown[] = []
    await p.route(actions, r => { posts.push(r.request().postDataJSON()); return r.continue() })
    await send.click()
    await expect.poll(() => posts).toEqual([expect.objectContaining({ name: 'briefing', v: 3, attachment: current })])
    await page.getByRole('button', { name: 'Sent', exact: true }).waitFor()
  } finally { await p.context().close() }
}, 30_000)

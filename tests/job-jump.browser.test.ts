import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`Jobs: reconnect keeps the same-label retry and jumps to its own card (${theme})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Copy checks' })
    const first = await thread.send('First copy'), second = await thread.send('Second copy')
    const barrier = await thread.send('Report received')
    const old = { thread_id: thread.id, id: 'copy', label: 'Packing', state: 'running', value: 2, max: 8,
      message_id: first.id, started_at: 100, updated_at: 101, detail: 'First report' }
    const retry = { ...old, message_id: second.id, started_at: 200, updated_at: 201, detail: 'New attempt', value: 1 }
    const history = { ...old, id: `@${first.id}`, updated_at: 110, ended_at: 110, state: 'done', value: 8 }
    const send = (job: typeof old) => f.hub.events.send('THREAD_JOB', { thread_id: thread.id, job }, { channelId: thread.id })
    const p = await f.page('desktop', { theme })
    const hold = Promise.withResolvers<void>()
    let connections = 0, reconnectRead = false, disconnect = async () => {}
    await p.routeWebSocket('**/client/events', ws => {
      connections++
      ws.connectToServer()
      disconnect = () => ws.close()
    })
    await p.route(`**/client/threads/${thread.id}/jobs`, async route => {
      if (connections < 2) return route.fulfill({ json: { jobs: [old] } })
      reconnectRead = true
      await hold.promise
      await route.fulfill({ json: { jobs: [retry, history] } })
    })
    try {
      await f.go(p, `#/c/${thread.id}`)
      const original = p.locator(`#m-${first.id} .job-card`)
      const next = p.locator(`#m-${second.id} .job-card`)
      await original.getByText('First report').waitFor()
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep this draft'); await draft.blur()
      await disconnect()
      await expect.poll(() => reconnectRead, { timeout: 8000 }).toBe(true)
      send({ ...old, updated_at: 102, detail: 'In flight', value: 3 })
      await original.getByText('In flight').waitFor({ timeout: 2500 })
      hold.resolve()
      await original.locator('summary').waitFor()
      await next.getByText('New attempt').waitFor({ timeout: 2500 })
      send({ ...old, state: 'stalled' })
      send({ ...retry, id: 'barrier', message_id: barrier.id, state: 'done', updated_at: 202 })
      await p.locator(`#m-${barrier.id} .job-card summary`).waitFor()
      expect(await original.getByRole('progressbar').count()).toBe(0)
      expect(await next.getByRole('progressbar').count()).toBe(1)
      await p.locator('.strip-count').click()
      const jobs = p.locator('.waiting-jobs')
      expect(await jobs.locator('.job-line').count()).toBe(1)
      await jobs.locator('.job-line').hover()
      const jump = jobs.getByRole('button', { name: 'Jump to job in chat' })
      await expect.poll(() => jump.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
      await jump.click()
      await p.locator(`#m-${second.id}.highlight .job-card`).waitFor({ timeout: 3500 })
      expect(await p.locator(`#m-${first.id}.highlight`).count()).toBe(0)
      expect(await draft.inputValue()).toBe('Keep this draft')
    } finally { hold.resolve(); await p.context().close() }
  }, 25_000)
}

for (const touch of [false, true]) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`Jobs: explicitly find an older card without paging on expansion (${theme}, ${touch ? 'phone' : 'desktop'})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Background progress' })
    const message = await thread.send('Building the search index')
    // Enough above him that the chat asks for no older page by itself (useMessageHistory.ts reserve), in one page.
    for (let i = 0; i < 48; i++) await thread.send(`Next section ${i}\nA work item with recent progress.\nChecking the findings.`)
    const response = await fetch(`${f.origin}/hub/jobs/${thread.id}/directory`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Building the search index', message_id: message.id, value: 77, max: 87, unit: 'sections', detail: 'Checking the final references' }),
    })
    expect(response.ok).toBe(true)
    const p = await f.page(touch ? 'phone' : 'desktop', { theme }, touch ? { ios: true, touch: true } : {})
    try {
      let older = 0
      await p.route(u => u.pathname === `/client/channels/${thread.id}/messages`, async route => {
        const asked = new URL(route.request().url()).searchParams
        if (asked.has('before')) older++
        if (asked.has('before') || asked.has('after')) return route.continue()
        const page = await (await route.fetch()).json()
        await route.fulfill({ json: { ...page, messages: page.messages.filter((m: { id: string }) => m.id !== message.id), hasMore: true } })
      })
      await f.go(p, `#/c/${thread.id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep my draft'); await draft.blur()
      expect(await p.locator(`#m-${message.id}`).count()).toBe(0)
      expect(older).toBe(0)
      const jobs = p.locator('.waiting-jobs')
      await p.locator('.strip-count').click()
      const line = jobs.locator('.job-line')
      if (touch) await line.tap()
      else await line.click()
      await jobs.getByText('Checking the final references').waitFor({ timeout: 2000 })
      if (!touch) await line.hover()
      const shots = process.env['JOB_JUMP_SHOTS']
      if (shots) await jobs.screenshot({ path: `${shots}/${theme}-${touch ? 'phone' : 'desktop'}.png`, animations: 'disabled' })
      expect(older).toBe(0)
      const jump = jobs.getByRole('button', { name: 'Jump to job in chat' })
      expect(await jump.count()).toBe(1)
      if (touch) await jump.tap()
      else {
        expect(await jump.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
        await p.mouse.move(1, 1); await line.focus(); await p.keyboard.press('Tab')
        expect(await jump.evaluate(el => document.activeElement === el)).toBe(true)
        await p.keyboard.press('Enter')
      }
      await p.locator(`#m-${message.id}.highlight .job-card`).waitFor({ timeout: 4500 })
      await jobs.waitFor({ state: 'detached' })
      expect(older).toBe(1)
      expect(await draft.inputValue()).toBe('Keep my draft')
    } finally { await p.context().close() }
  }, 30_000)
}

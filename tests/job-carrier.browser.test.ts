import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const body = '**Packing** · 2 of 8 files · 25% ▰▰▰▱▱▱▱▱▱▱ · Batch A · 3s'
const running = `${body} · updated <t:1796817000:R>`
const stalled = `⚠ ${body} · stalled, last update <t:1796817000:t> (<t:1796817000:R>)`

test.skipIf(!ready)('a late list cannot drop a new job or revive a deleted one; untouched jobs still load', async () => {
  for (const empty of [true, false]) {
    const thread = await f.demo.kimaki.threads.create({ name: 'Packing checks' })
    const post = await thread.send(running)
    const fenced = await thread.send(`\`\`\`text\n${running}\n\`\`\``)
    const send = async (id: string, method: 'DELETE' | 'PUT') => {
      const r = await fetch(`${f.origin}/hub/jobs/${thread.id}/${id}`, {
        method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
        body: method === 'PUT' ? JSON.stringify({ label: id, state: 'running', value: 5, max: 8, message_id: id === 'Packing' ? post.id : null }) : undefined,
      })
      expect(r.ok).toBe(true)
    }
    if (!empty) {
      await send('Removed', 'PUT')
      await send('Untouched', 'PUT')
    }
    const p = await f.page('phone', {}, { ios: true, touch: true })
    let release = () => {}, captured = false
    const gate = new Promise<void>(resolve => { release = resolve })
    const path = `**/client/threads/${thread.id}/jobs`
    await p.route(path, async route => {
      const response = await route.fetch()
      captured = true
      await gate
      await route.fulfill({ response })
    })
    try {
      await f.go(p, `#/c/${thread.id}`)
      const row = p.locator(`#m-${post.id}`)
      await row.waitFor()
      await expect.poll(() => captured).toBe(true)
      expect(await p.locator(`#m-${fenced.id}`).innerText()).toContain('▰▰▰▱')
      if (!empty) await send('Removed', 'DELETE')
      await send('Packing', 'PUT')
      const strip = p.locator('.status-line .strip-count')
      await strip.click()
      const jobs = p.locator('.waiting-jobs .job-line')
      await jobs.getByText('Packing').waitFor()
      const read = p.waitForResponse(path)
      release()
      await (await read).finished()
      if (!empty) await jobs.getByText('Untouched').waitFor()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await jobs.locator('.job-label').allInnerTexts()).toEqual(empty ? ['Packing'] : ['Packing', 'Untouched'])
      expect(await row.locator('.job-card').count()).toBe(1)
      expect(await row.innerText()).toContain('5 of 8')
      expect(await row.innerText()).not.toMatch(/[▰▱]/)
    } finally { release(); await p.context().close() }
  }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: one job per carrier before the read, during updates and after reconnect`, async () => {
    const thread = f.demo.thread
    const item = await thread.send(running)
    const other = await thread.send(stalled)
    const stale = await thread.send(`${body} · ended as stale, last update <t:1796817000:R>`)
    const example = await thread.send(`Example: ${running}`)
    const pasted = await thread.send(running)
    const report = async (patch: Record<string, unknown>) => {
      const r = await fetch(`${f.origin}/hub/jobs/${thread.id}/pack-${size}`, {
        method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Packing', message_id: item.id, max: 8, unit: 'files', ...patch }),
      })
      expect(r.ok).toBe(true)
    }
    await report({ value: 3, state: 'running' })
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    await p.route(`**/client/channels/${thread.id}/messages?*`, async route => {
      const response = await route.fetch()
      const json = await response.json()
      for (const m of json.messages) if (m.id === pasted.id) m.author = { id: f.owner, bot: false, username: 'Reviewer' }
      await route.fulfill({ json })
    })
    let release = () => {}
    const hold = new Promise<void>(resolve => { release = resolve })
    let reads = 0, captured = false
    let disconnect = async () => {}
    if (size === 'desktop') await p.routeWebSocket('**/client/events', ws => {
      ws.connectToServer()
      disconnect = () => ws.close()
    })
    const path = `**/client/threads/${thread.id}/jobs`
    await p.route(path, async r => {
      if (++reads === 1) {
        const response = await r.fetch()
        captured = true
        await hold
        await r.fulfill({ response })
      } else if (reads === 2) await r.fulfill({ status: 503, json: { error: 'temporarily unavailable' } })
      else await r.continue()
    })
    const row = p.locator(`#m-${item.id}`)
    const card = row.locator('.job-card')
    const capture = async (name: string) => {
      if (!stage) return
      for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await row.screenshot({ path: `${shots}/${stage}-${size}-${theme}-${name}.png`, animations: 'disabled' })
      }
    }
    try {
      await f.go(p, `#/c/${thread.id}`)
      await row.waitFor()
      await expect.poll(() => captured).toBe(true)
      await capture('cold')
      expect.soft(await row.innerText()).not.toMatch(/[▰▱]/)
      expect.soft(await card.count()).toBe(1)
      expect.soft(await p.locator(`#m-${other.id} .job-card.stalled`).count()).toBe(1)
      expect.soft(await p.locator(`#m-${stale.id} .job-outcome`).count()).toBe(1)
      expect(await p.locator(`#m-${example.id}`).innerText()).toContain('▰▰▰▱')
      expect(await p.locator(`#m-${pasted.id}`).innerText()).toContain('▰▰▰▱')
      await item.edit(stalled)
      await report({ state: 'stalled', value: 6, detail: 'Read paused' })
      await card.getByText('Read paused').waitFor()
      await capture('live')
      const received = p.waitForResponse(path)
      release()
      await (await received).finished()
      await p.locator('.status-line .strip-count').click()
      expect(await p.locator('.waiting-jobs .job-line').innerText()).toContain('6 done · 2 left')
      expect(await card.innerText()).toContain('No update since')
      expect(await row.innerText()).not.toMatch(/[▰▱]/)
      await p.locator('.status-line .strip-count').click()
      // The synthetic native bridge has no reconnect loop. Test a failed
      // cold read there, and a failed socket resync in the desktop browser.
      if (size === 'desktop') await disconnect()
      else await p.reload()
      await expect.poll(() => reads, { timeout: 12_000 }).toBeGreaterThanOrEqual(2)
      await row.waitFor()
      expect(await row.innerText()).not.toMatch(/[▰▱]/)
      await expect.poll(() => reads, { timeout: 8_000 }).toBeGreaterThanOrEqual(3)
      await card.getByText('Read paused').waitFor()
      await report({ state: 'failed', error: 'Folder unavailable' })
      await card.locator('summary').click()
      await card.locator('.job-report .job-error', { hasText: 'Folder unavailable' }).waitFor()
      await report({ state: 'running', value: 1 })
      await card.getByRole('progressbar').waitFor()
      await report({ state: 'done', value: 8 })
      await card.locator('summary').waitFor()
      await p.reload()
      await card.locator('summary').click()
      expect(await card.innerText()).toContain('8 of 8 files')
      expect(await row.locator('.job-card').count()).toBe(1)
      expect(await p.locator(`#m-${other.id} .job-card.stalled`).count()).toBe(1)
    } finally {
      release()
      await report({ state: 'done', value: 8 })
      await p.context().close()
    }
  }, 60_000)
}

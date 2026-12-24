import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let first: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const [id, label, value, max, state] of [
    ['index', 'Indexing the library', null, null, 'running'],
    ['scan', 'Scanning files', 12, null, 'running'],
    ['build', 'Checking the release', 3, 6, 'stalled'],
    ['review', 'Reviewing the archive', 356, 644, 'running'],
  ] as const) {
    const message_id = (await f.demo.thread.send(label)).id
    if (id === 'review') first = message_id
    const r = await fetch(`${f.origin}/hub/jobs/${f.demo.thread.id}/${id}`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label, message_id, value, max, state, unit: 'files', detail: 'Detailed breakdown only in chat' }),
    })
    expect(r.ok).toBe(true)
  }
}, 90000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('a job older than the loaded chat still opens and updates without paging', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Long running checks' })
  const message_id = (await thread.send('Checking the archive')).id
  const report = async (value: number) => {
    const r = await fetch(`${f.origin}/hub/jobs/${thread.id}/archive`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Checking the archive', message_id, value, max: 100, detail: `Checked ${value} files` }),
    })
    expect(r.ok).toBe(true)
  }
  await report(21)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    let earlier = 0
    await p.route(u => u.pathname === `/client/channels/${thread.id}/messages`, async route => {
      if (new URL(route.request().url()).searchParams.has('before')) earlier++
      const page = await (await route.fetch()).json()
      await route.fulfill({ json: { ...page, messages: page.messages.filter((m: { id: string }) => m.id !== message_id) } })
    })
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.strip-count').tap()
    await p.locator('.job-line').tap()
    const detail = p.locator('.waiting-jobs .job-detail')
    await expect.poll(() => detail.allTextContents()).toEqual(['Checked 21 files'])
    await report(53)
    await expect.poll(() => detail.allTextContents()).toEqual(['Checked 53 files'])
    expect(earlier).toBe(0)
    expect(await p.getByText('That message is no longer here').count()).toBe(0)
  } finally { await p.context().close() }
})

for (const mode of ['desktop', 'phone', 'phone-app', 'tablet', 'tablet-app'] as const) {
  test.skipIf(!ready)(`${mode}: quick counts and a slim meter lead back to full job details`, async () => {
    const touch = mode !== 'desktop'
    const p = await f.page(mode.startsWith('tablet') ? { width: 1024, height: 768 } : touch ? 'phone' : 'desktop', {}, { touch, ios: mode.endsWith('app') })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const box = p.locator('.composer textarea').first()
      await box.fill('Keep this draft')
      await box.blur()
      await p.locator('.strip-count', { hasText: '4 running' }).click()
      const jobs = p.locator('.waiting-jobs')
      const row = jobs.getByRole('button', { name: /Reviewing/ })
      await row.waitFor()
      if (stage) for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await jobs.screenshot({ path: `${shots}/${stage}-${mode}-${theme}.png`, animations: 'disabled' })
      }
      expect(await jobs.innerText()).not.toMatch(/breakdown|%|since/)
      expect(await row.innerText()).toContain('356 done · 288 left')
      expect(await jobs.locator('.job-track').count()).toBe(2)
      expect(await jobs.innerText()).toContain('Stalled')
      expect(await jobs.innerText()).toContain('12 files')
      const dims = await row.evaluate(el => {
        const track = el.querySelector('.job-track')!.getBoundingClientRect()
        return [track.height, el.querySelector('.job-track i')!.getBoundingClientRect().width / track.width, el.getBoundingClientRect().height]
      })
      expect(dims[0]).toBeLessThanOrEqual(4)
      expect(dims[1]).toBeCloseTo(356 / 644, 2)
      if (touch) expect(dims[2]).toBeGreaterThanOrEqual(44)
      // A row press expands it in place (Xipz, 16 Dec); Jump is the one control that leads back to the card.
      if (touch) await row.tap()
      else await row.click()
      await expect.poll(() => row.getAttribute('aria-expanded')).toBe('true')
      const jump = jobs.getByRole('button', { name: 'Jump to job in chat' }).first()
      if (touch) await jump.tap()
      else await jump.click()
      await jobs.waitFor({ state: 'detached' })
      await p.locator(`#m-${first} .job-detail`, { hasText: 'Detailed breakdown' }).waitFor()
      expect(await box.inputValue()).toBe('Keep this draft')
    } finally { await p.context().close() }
  }, 30000)
}

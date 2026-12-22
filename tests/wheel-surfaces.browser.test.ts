// Controls for the native scrollers outside chat. Neither uses chat's follow behaviour.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const kind of ['list', 'sheet'] as const)
  test.skipIf(!behaviour)(`native wheel and reversal over the ${kind}`, async () => {
    const p = await f.page(kind === 'list' ? { width: 1376, height: 1032 } : { width: 440, height: 320 })
    try {
      if (kind === 'list') await rewriteState(p, s => ({ ...s, threads: [], favourites: [], channels: Array.from({ length: 56 }, (_, i) => ({
        id: i ? String(8100 + i) : f.demo.kimaki.id, name: `Garden ${i}`, type: 0, position: i, guild_id: s.guild!.id,
      })) }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (kind === 'sheet') await p.locator('.chat-header .chat-title').click()
      const pane = p.locator(kind === 'list' ? '.channel-list' : '.sheet.panel-sheet')
      const row = pane.locator(kind === 'list' ? 'button.channel' : '.member').first()
      await row.waitFor()
      await pane.hover()
      const top = () => pane.evaluate(e => e.scrollTop)
      expect(await pane.evaluate(e => e.scrollHeight - e.clientHeight - e.scrollTop)).toBeGreaterThan(42)
      for (const dy of [40, -2, 1, -3, 4, -40]) {
        const start = await top()
        await p.mouse.wheel(0, dy)
        await expect.poll(top).toBe(start + dy)
        await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
        expect(await top() - start, `${kind}: wheel ${dy}`).toBe(dy)
      }
    } finally { await p.context().close() }
  }, 60_000)

for (const kind of ['reasoning', 'progress'] as const)
test.skipIf(!behaviour)(`scrolling inside live ${kind} keeps the line and leaves the thread alone`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Reading ${kind}` })
  for (let i = 0; i < 65; i++) await thread.send(`Update ${i}\nOne more line`)
  const title = 'Compare charts'
  // A single live step has no group button. Keep a completed step in the group.
  await thread.send('-# ┣ read _Read the charts_')
  await thread.send(kind === 'reasoning' ? `-# thinking · 3s · ${title}` : `-# ┣ shell _${title}_`)
  const p = await f.page({ width: 1032, height: 1376 }, { [`vocorum.steps.${kind}`]: '1' })
  const view = (seq: number, lines: number) => {
    const text = Array.from({ length: lines }, (_, i) => `Chart ${i}`).join('\n')
    return { thread_id: thread.id, run: 'charts', seq,
      reasoning: kind === 'reasoning' ? { block: 'a', offset: 0, text } : null,
      tools: kind === 'progress' ? [{ id: 'chart', title, name: 'shell', status: 'running', progress: text }] : [] }
  }
  const publish = async (lines: number) => {
    f.hub.events.send('THREAD_LIVE', view(lines, lines), { channelId: thread.id })
    await f.hub.events.flush()
  }
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await p.route('**/client/overview', r => r.fulfill({ json: { machines: [], sessions: [{ id: thread.id, state: 'busy', since: new Date().toISOString(), title, lastStep: title }] } }))
    await p.route(`**/client/threads/${thread.id}/live`, r => r.fulfill({ json: view(1, 25) }))
    let pages = 0
    p.on('request', r => { const u = new URL(r.url()); if (u.pathname.endsWith(`/channels/${thread.id}/messages`) && u.searchParams.has('before')) pages++ })
    await f.go(p, `#/c/${thread.id}`)
    const chat = p.locator('.chat-history').first()
    await chat.locator('.steps').last().waitFor()
    await publish(25)
    const progress = chat.locator(`.steps-live .step-${kind}`).first()
    await progress.waitFor()
    await p.evaluate(() => document.fonts.ready.then(() => undefined))
    const top = () => progress.evaluate(el => el.scrollTop)
    const gap = () => progress.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
    await expect.poll(gap).toBe(0)
    await progress.hover()
    await expect.poll(() => chat.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBe(0)
    const start = await top()
    const outer = await chat.evaluate(el => el.scrollTop)
    expect(start).toBeGreaterThan(40)
    expect(outer).toBeGreaterThan(40)
    const initial = pages
    await p.mouse.wheel(0, -2)
    await expect.poll(top).toBe(start - 2)
    await publish(26)
    await expect.poll(() => progress.textContent()).toContain('Chart 25')
    expect.soft(await top()).toBe(start - 2)
    expect.soft(pages).toBe(initial)
    expect.soft(await chat.evaluate(el => el.scrollTop)).toBe(outer)
    await p.mouse.wheel(0, 100)
    await expect.poll(gap).toBe(0)
    await publish(27)
    await expect.poll(() => progress.textContent()).toContain('Chart 26')
    await expect.poll(gap).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

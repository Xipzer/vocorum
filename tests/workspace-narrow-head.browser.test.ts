// The head of a narrow Workspace beside the chat: a page or a file with versions keeps its name readable. The arrows and
// the other tools give way to a line of their own, and stand beside the name again where there is room.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const date = new Date().toISOString()
const versions = (id: string, n: number, type: string, end: string) => Array.from({ length: n }, (_, i) => ({ v: i + 1, at: date, filename: `${id}.${end}`, size: 9_400, content_type: type, url: `/attachments/${100 + i}/${id}.${end}`, ...(type === 'text/html' && { page_url: `/narrow-frame/${i + 1}` }) }))
const item = (kind: 'html' | 'doc', n: number) => ({ id: 'launch', title: 'Launch film storyboard', v: n, kind, machine: 'kimaki', updated_at: date, seen_v: n, versions: kind === 'html' ? versions('launch', n, 'text/html', 'html') : versions('launch', n, 'text/markdown', 'md') })

for (const kind of ['html', 'doc'] as const) test.skipIf(!ready)(`${kind}: its name stays readable in a narrow panel when it gets versions`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Narrow head ${kind}` })
  await thread.send('Published')
  const p = await f.page('desktop')
  try {
    await p.route(`**/client/threads/${thread.id}/workspace`, (r) => r.fulfill({ json: { items: [item(kind, 3)], thread_id: thread.id } }))
    await p.route('**/client/threads/*/workspace/**', (r) => r.fulfill({ json: {} }))
    await p.route('**/narrow-frame/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><h1>Shots</h1>' }))
    await p.route('**/attachments/*/launch.*', (r) => r.fulfill({ contentType: 'text/markdown', body: '# Shots' }))
    await f.go(p, `#/c/${thread.id}?w=launch@2`)
    const pop = p.locator('.workspace-pop'), name = pop.locator('.wsp-title .look-name'), steps = pop.locator('.look-versions')
    await steps.waitFor()
    const width = async (px: number) => {
      const edge = (await pop.locator('.wsp-resize').boundingBox())!, box = (await pop.boundingBox())!
      await p.mouse.move(edge.x + edge.width / 2, edge.y + 200)
      await p.mouse.down()
      await p.mouse.move(box.x + box.width - px, edge.y + 200, { steps: 4 })
      await p.mouse.up()
      await expect.poll(async () => Math.abs((await pop.boundingBox())!.width - px)).toBeLessThanOrEqual(2)
    }
    const look = () => pop.evaluate((el) => {
      const at = (what: string) => el.querySelector(what)!.getBoundingClientRect(), name = el.querySelector('.look-name')!, head = at('.wsp-head')
      const tools = [...el.querySelectorAll('.wsp-head .icon-button')].map((b) => b.getBoundingClientRect())
      return { whole: name.scrollWidth <= name.clientWidth, under: at('.look-versions').top >= at('.wsp-title').bottom - 4, inside: tools.every((b) => b.left >= head.left && b.right <= head.right && b.top >= head.top && b.bottom <= head.bottom) }
    })
    await width(420)
    await still(p, `narrow-head-${kind}-420`)
    expect(await look()).toEqual({ whole: true, under: true, inside: true })
    // The arrows work from there.
    await steps.getByRole('button', { name: 'Older version' }).click()
    await expect.poll(() => steps.innerText()).toMatch(/v1\/3/)
    await width(620)
    await still(p, `narrow-head-${kind}-620`)
    expect(await look()).toEqual({ whole: true, under: false, inside: true })
    expect(await name.innerText()).toBe('Launch film storyboard')
  } finally { await p.context().close() }
}, 60_000)

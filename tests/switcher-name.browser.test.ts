// The quick switcher on a narrow screen: the name he looks for is whole; its channel and server give way.
// (They kept their full width, and every thread of a project read "Vocorum pa…".)
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: a thread's name is whole beside a long channel and server`, async () => {
  await f.demo.kimaki.threads.create({ name: 'Harbour ferry and island' })
  const p = await f.page(size)
  try {
    await rewriteState(p, (s) => ({ ...s, guild: { ...s.guild, name: 'The Harbour Workshop' }, guilds: [{ ...s.guild, name: 'The Harbour Workshop', icon: null }, { ...s.guild, id: '123456789012345678', name: 'Friends', icon: null }],
      channels: s.channels.map((c) => c.id === f.demo.kimaki.id ? { ...c, name: 'harbour-timetable' } : c) }))
    await p.reload()
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+k')
    await p.locator('.switcher input').fill('Harbour')
    const row = p.locator('.switcher-item', { hasText: 'Harbour ferry and island' }).first()
    await row.locator('.switcher-side', { hasText: 'The Harbour Workshop' }).waitFor()
    expect(await row.evaluate((el) => { const l = el.querySelector('.switcher-label')!, r = el.getBoundingClientRect(); return { whole: l.scrollWidth <= l.clientWidth, inside: [...el.children].every((c) => c.getBoundingClientRect().right <= r.right) } })).toEqual({ whole: true, inside: true })
  } finally { await p.context().close() }
}, 60_000)

// A phone's rail draws its servers larger (48): the size stays in the rail (it made a server in the switcher and in the emoji rail 48 too).
for (const [name, size, tile] of [['computer', 'desktop', 40], ['phone', { width: 440, height: 956 }, 48], ['iPad', { width: 1032, height: 1376 }, 48]] as const) test.skipIf(!behaviour)(`a server in the switcher is as large as the other rows' icons, a ${name}`, async () => {
  const p = await f.page(size, {}, name === 'computer' ? {} : { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+k')
    await p.locator('.switcher input').fill('*')
    const mark = p.locator('.switcher-item .switcher-guild').first()
    await mark.waitFor()
    expect(await mark.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])).toEqual([20, 20])
    expect(await p.locator('.rail [data-server] > .rail-guild').first().evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(tile)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a name out of view is not worked out as the switcher opens, and at a further letter none is again', async () => {
  const p = await f.page('desktop')
  try {
    await rewriteState(p, (s) => { const one = s.channels.find((c) => c.id === f.demo.kimaki.id)!; return { ...s, channels: [...s.channels, ...Array.from({ length: 400 }, (_, i) => ({ ...one, id: String(700000000000000000n + BigInt(i)), name: `ferry-${i}` }))] } })
    await p.reload()
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(() => {
      const w = window as unknown as { read: Set<string>; times: number }, replace = String.prototype.replace
      w.read = new Set(); w.times = 0
      String.prototype.replace = function (this: string, ...a: unknown[]) { if (/^ferry-\d+$/.test(String(this))) { w.read.add(String(this)); w.times++ } return Reflect.apply(replace, this, a) as string }
    })
    const read = () => p.evaluate(() => { const w = window as unknown as { read: Set<string>; times: number }, was = [w.read.size, w.times]; w.read.clear(); w.times = 0; return { names: was[0]!, times: was[1]! } })
    await p.keyboard.press('Control+k')
    await p.locator('.switcher-item').nth(20).waitFor()
    expect((await read()).names).toBeLessThanOrEqual(50)
    await p.keyboard.type('f')
    await p.locator('.switcher-item', { hasText: 'ferry-' }).nth(20).waitFor()
    expect((await read()).names).toBeGreaterThan(300)
    await p.keyboard.type('erry-39')
    await p.locator('.switcher-item.picked', { hasText: 'ferry-39' }).waitFor()
    expect(await read()).toEqual({ names: 0, times: 0 })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a word finds names that hold it or come near it, not every title long enough to have its letters', async () => {
  for (const name of ['Harbour loader plan', 'Look over all the doors and report', 'Lantern oil and dry rope']) await f.demo.kimaki.threads.create({ name })
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+k')
    const box = p.locator('.switcher input'), found = () => p.locator('.switcher-item .switcher-label').allTextContents()
    await box.fill('loader')
    await expect.poll(found).toEqual(['Harbour loader plan'])
    for (const near of ['harb plan', 'hlp', 'loadr']) {
      await box.fill(near)
      await expect.poll(found, { message: near }).toContain('Harbour loader plan')
    }
  } finally { await p.context().close() }
}, 60_000)

// A conversation says nothing about need, a channel says "no": both are recent, under one heading.
test.skipIf(!behaviour)('a direct message between channels does not repeat the heading', async () => {
  const other = await f.demo.website.threads.create({ name: 'Ferry times' }), p = await f.page('desktop')
  try {
    const dm = '1600000000000000001'
    await rewriteState(p, (s) => ({ ...s, private_channels: [...(s.private_channels ?? []), { id: dm, type: 1, recipients: [{ id: '1600000000000000002', username: 'sam', global_name: 'Sam' }], last_message_id: dm } as never] }))
    await p.reload()
    for (const to of [other.id, dm, f.demo.kimaki.id, f.demo.website.id]) await f.go(p, `#/c/${to}`)
    await p.keyboard.press('Control+k')
    await p.locator('.switcher-item', { hasText: 'Sam' }).waitFor()
    const heads = await p.locator('.switcher-head').allInnerTexts()
    expect(heads).toEqual([...new Set(heads)])
  } finally { await p.context().close() }
}, 60_000)

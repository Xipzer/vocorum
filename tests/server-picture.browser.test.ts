// A server's picture that did not load (the hub is away, and the device no longer has it) gives way to the server's
// letters, never the browser's broken picture; when the hub is back it is asked for again. Both engines.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test.skipIf(!behaviour)('a server picture that does not load shows the letters, and comes with the hub', async () => {
  const p = await f.page('desktop')
  let there = false
  try {
    await rewriteState(p, (state) => ({ ...state, guilds: state.guilds?.map((g) => ({ ...g, icon: 'seen' })) }))
    await p.route('**/client/guild-icons/**', (r) => there ? r.fulfill({ contentType: 'image/png', body: PNG }) : r.fulfill({ status: 503 }))
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const mark = p.locator('.rail-item[data-rail-server] .rail-guild').first()
    // It is asked for once more as the connection comes, then the letters stay.
    const drawn = () => mark.evaluate((el) => [/^\p{L}{1,3}$/u.test((el as HTMLElement).innerText), el.querySelectorAll('img').length, el.classList.contains('has-icon')])
    await p.waitForTimeout(1500)
    expect(await drawn()).toEqual([true, 0, false])
    await hub.away()
    there = true
    await hub.back()
    await expect.poll(() => mark.locator('img').evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([1])
  } finally { await p.context().close() }
}, 60_000)

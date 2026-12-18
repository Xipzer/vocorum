// A test fixture (src/fixtures.ts) is in no list, yet its link opens it: #/c/<thread id> shows that
// thread with its messages and its own message box, not another channel, and the channel list
// never names it. This is how the device rigs reach it (vocorum://open/c/<id> on the phone).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'

let f: Fold, api: TestDevice
let thread = ''
const NAME = 'devices-fixture-7f3a91'

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  api = await pairedDevice(f.hub, 'rig')
  const g = f.hub.options.config.guildId
  const category = (await api.json(`/client/guilds/${g}/channels`, { method: 'POST', json: { name: 'Test fixtures', type: 4 } })).id
  const channel = (await api.json(`/client/guilds/${g}/channels`, { method: 'POST', json: { name: 'devices-fixtures', type: 0, parent_id: category } })).id
  const first = await api.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'Test thread for device tests' } })
  thread = (await api.json(`/client/channels/${channel}/messages/${first.id}/threads`, { method: 'POST', json: { name: NAME } })).id
  await api.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'A synthetic line in the fixture.' } })
  await api.json('/client/fixtures', { method: 'PUT', json: { channel_id: category, fixture: true } })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`on a ${size}, #/c/<fixture> opens the fixture though no list has it`, async () => {
    const p = await f.page(size)
    await f.go(p, `#/c/${thread}`)
    await p.getByText('A synthetic line in the fixture.').waitFor()
    const box = p.locator('.chat:not(.split) .composer textarea').first()
    // The phone placeholder is cut to its line (fit-line.ts); the box's name keeps the whole thread name.
    expect(await box.getAttribute('aria-label')).toContain(NAME)
    expect(new URL(p.url()).hash).toBe(`#/c/${thread}`)
    const list = await p.locator('.sidebar').first().textContent()
    expect(list).not.toContain('devices-fixtures')
    expect(list).not.toContain('Test fixtures')
    expect(list).not.toContain(NAME)
    // Not a recent visit: the quick switcher's recents never offer it.
    expect(await p.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('recent-channels:'))
      .flatMap(key => JSON.parse(localStorage.getItem(key) ?? '[]') as string[]))).not.toContain(thread)
    await p.context().close()
  }, 90_000)

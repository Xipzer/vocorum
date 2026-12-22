// A Mentions list that is open takes a new mention as it arrives, on top, and several sent
// together are read once. A message that does not name him asks nothing of the hub.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('a mention that arrives while Mentions is open is shown', async () => {
  const me = `<@${f.owner}>`
  await f.demo.website.send(`${me} the first one`)
  const p = await f.page('desktop', { mentionsDensity: 'all' })
  await f.go(p, '#/inbox')
  const row = (text: string) => p.locator('.mentions-page .cm-row').filter({ hasText: text })
  await row('the first one').waitFor()
  let reads = 0
  p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/inbox') reads++ })
  await f.demo.website.send('nobody is named here')
  await f.hub.events.flush()
  await p.waitForTimeout(600)
  expect(reads).toBe(0)
  // Different words: lines that differ by a number are one row (mention-fold).
  const later = ['the build is green', 'lunch is here', 'which colour do you want', 'the door is open']
  for (const text of later) await f.demo.website.send(`${me} ${text}`)
  for (const text of later) await row(text).waitFor()
  await row('the first one').waitFor()
  expect(reads).toBeLessThan(4)
  await p.context().close()
}, 60_000)

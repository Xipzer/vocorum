// One computer's agent writes to another's: `kimaki send` to a channel of another machine posts the words
// with the order for the other Kimaki in an embed that is nothing but a footer, and the answer the same way.
// That is machine to machine (Kimaki src/remote-send.ts): the words show, the order does not.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const ids: string[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const [words, embeds] of [
    ['From the laptop: the build is green.', [{ footer: { text: 'kimaki-send-v2:{"requestId":"0123456789abcdef","options":{"threadId":"123456789012345678"}}' } }]],
    ['Taken by the laptop.', [{ footer: { text: 'kimaki-result-v2:0123456789abcdef:{"threadId":"123456789012345678","sessionId":"ses_1"}' } }]],
    ['A bot that writes a footer of its own.', [{ footer: { text: 'Built by example-ci' } }]],
  ] as const) {
    const m = await f.demo.website.send(words)
    await f.hub.twin.prisma.message.update({ where: { id: m.id }, data: { embeds: JSON.stringify(embeds) } })
    ids.push(m.id)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('an order from one computer to another shows its words and no raw card; any other footer stays', async () => {
  const p = await f.page({ width: 1280, height: 800 })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${ids[2]} .embed-card`).waitFor()
    for (const id of ids.slice(0, 2)) expect(await p.locator(`#m-${id} .embeds`).count()).toBe(0)
    expect(await p.locator(`#m-${ids[0]}`).innerText()).toContain('the build is green')
    expect(await p.locator(`#m-${ids[2]} .embed-card`).innerText()).toContain('Built by example-ci')
  } finally { await p.context().close() }
}, 60_000)

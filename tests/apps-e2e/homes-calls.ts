// The page's calls to the app, as calls.rs wraps them, in a real web view (homes.ts --calls): ordinary ones, a large answer, a
// refused one, a page that loads anew while a call waits, and a call that breaks on a page that lives on. What the app does
// for a call is counted outside of it: `pair_by_code` asks the hub he names, and here that is an address that never answers.
import assert from 'node:assert/strict'
import net from 'node:net'
import type { AddressInfo } from 'node:net'

/** An address that takes what is asked and never answers. `asked`: how often it was. */
export async function silent(port = 0) {
  const open = new Set<net.Socket>(), at = { port, asked: 0, close() { for (const one of open) one.destroy(); server.close() } }
  const server = net.createServer((one) => {
    open.add(one)
    one.on('error', () => {})
    one.on('close', () => open.delete(one))
    one.once('data', (head) => { if (String(head).startsWith('GET /vocorum-hub.json ')) at.asked++ })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  at.port = (server.address() as AddressInfo).port
  return at
}

/** `ask`: what an expression comes to in the page. `ready`: the page is signed in. */
type Where = { at: Awaited<ReturnType<typeof silent>>; ask: <T>(expression: string) => Promise<T | null>; ready: () => Promise<unknown>; check: (what: string, does: () => Promise<unknown>) => Promise<unknown>; until: (what: string, is: () => boolean | Promise<boolean>, seconds?: number) => Promise<unknown>; sleep: (ms: number) => Promise<unknown> }
export async function calls({ at, ask, ready, check, until, sleep }: Where) {
  type Said = { v?: unknown; e?: string }
  // Tauri says in the console that a call broke and goes the other way from then on. The page notes that.
  const HEARS = `window.__calls ??= (() => { const heard = { other: 0 }, warn = console.warn; console.warn = (...words) => { if (/custom protocol failed/.test(String(words[0]))) heard.other++; warn.apply(console, words) }; return heard })()`
  const INVOKE = 'window.__TAURI_INTERNALS__.invoke'
  const other = () => ask<number>(`(${HEARS}).other`)
  const code = `${INVOKE}('pair_by_code', { code: 'ZZZ999', hub: '127.0.0.1:${at.port}' }).catch(() => {})`
  const goesOn = async () => { await ask(HEARS); assert.deepEqual(await ask(`${INVOKE}('hub_socket_open', { path: '/nowhere', query: '', channel: '__CHANNEL__:1' }).then((v) => ({ v }), (e) => ({ e: String(e) }))`), { e: '/nowhere is not a socket the app opens' }) }

  await check('signed in, twenty ordinary calls at once are answered, all the first way', async () => {
    await ask(HEARS)
    const began = Date.now()
    assert.deepEqual(await ask(`Promise.all([...Array(20)].map(() => ${INVOKE}('alerts_there').then(() => 1))).then((all) => all.length)`), 20)
    assert.equal(await other(), 0)
    return `${Date.now() - began} ms`
  })
  await check('a large answer comes whole', async () => {
    // The app says back what it was given where a yes or no was wanted.
    const said = await ask<{ whole: boolean; long: number; ms: number }>(`(async () => {
      const text = Array.from({ length: 600000 }, (_, i) => (i * 7919 % 46656).toString(36)).join('-'), began = performance.now()
      const said = await ${INVOKE}('set_alerts', { on: text }).then(() => '', String)
      return { whole: said.includes(text), long: said.length, ms: Math.round(performance.now() - began) }
    })()`)
    assert.ok(said?.whole && said.long > 2_000_000, JSON.stringify(said))
    assert.equal(await other(), 0)
    return `${said.long} letters in ${said.ms} ms`
  })
  await check('a refused call says why, once', async () => {
    await goesOn()
    assert.equal(await other(), 0)
  })
  await check('the page loads anew while a call waits: the app does not do it again', async () => {
    const before = at.asked
    await ask(`(void ${code}, 1)`)
    await until('the call', () => at.asked === before + 1)
    await ask('(setTimeout(() => location.reload(), 50), 1)')
    await sleep(6000)
    await ready()
    assert.equal(at.asked, before + 1)
    await goesOn()
  })
  await check('a call that breaks on a page that lives on is sent once more, after its moment', async () => {
    const before = at.asked
    await ask(`(() => {
      const send = window.fetch, line = new AbortController()
      window.fetch = (to, init) => send(to, String(to).includes('pair_by_code') ? { ...init, signal: line.signal } : init)
      window.__breaks = () => { window.fetch = send; line.abort() }
      return (void ${code}, 1)
    })()`)
    await until('the call', () => at.asked === before + 1)
    await ask('(window.__breaks(), 1)')
    await sleep(1000)
    assert.equal(at.asked, before + 1, 'at once')
    await until('the second one', () => at.asked === before + 2, 10)
    await sleep(2000)
    assert.equal(at.asked, before + 2)
    await goesOn()
  })
}

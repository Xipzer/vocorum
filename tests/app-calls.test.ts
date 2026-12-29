// The page's calls to the app: one that a reload cuts off is not done twice (apps/desktop/src-tauri/src/calls.rs).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const SCRIPT = /pub const SCRIPT: &str = r#"(.*?)"#;/s.exec(fs.readFileSync(path.join(import.meta.dirname, '../apps/desktop/src-tauri/src/calls.rs'), 'utf8'))![1]!
const IPC = 'ipc://localhost/'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A page with the script (`cured`), and Tauri's sender as its ipc-protocol.js is: a call that breaks goes at once by `posted`. */
function page(web: (to: string) => Promise<Response>, cured = true) {
  const posted: string[] = [], came: Array<[string, unknown]> = []
  const window: Record<string, any> = { fetch: web, __TAURI_INTERNALS__: { convertFileSrc: (cmd: string, scheme: string) => `${scheme}://localhost/${cmd}` } }
  window['top'] = window
  if (cured) new Function('window', SCRIPT)(window)
  let failed = false
  const invoke = (cmd: string) => {
    if (failed) return void posted.push(cmd)
    window['fetch'](IPC + cmd, { method: 'POST' })
      .then((response: Response) => {
        const how = response.headers.get('Tauri-Response') === 'ok' ? 'ok' : 'error'
        switch ((response.headers.get('content-type') || '').split(',')[0]) {
          case 'application/json': return response.json().then((r) => [how, r])
          case 'text/plain': return response.text().then((r) => [how, r])
          default: return response.arrayBuffer().then((r) => [how, r])
        }
      })
      .then((said: [string, unknown]) => void came.push(said), () => { failed = true; invoke(cmd) })
  }
  return { invoke, posted, came, fetch: (to: string) => window['fetch'](to) as Promise<Response> }
}
const answer = (body: ConstructorParameters<typeof Response>[0], type: string, how = 'ok') => new Response(body, { headers: { 'content-type': type, 'Tauri-Response': how } })
const soon = () => vi.advanceTimersByTimeAsync(10)
const later = () => vi.advanceTimersByTimeAsync(5000)

test('an ordinary call, one with a large answer and one that is refused come as they are', async () => {
  const large = new Uint8Array(20_000_000).map((_, i) => i % 251)
  const answers: Record<string, () => Response> = {
    small: () => answer('{"a":[1,"é"]}', 'application/json'), words: () => answer('Grüße', 'text/plain'), nothing: () => answer('null', 'application/json'),
    large: () => answer(large, 'application/octet-stream'), refused: () => answer('"NOT_HERE"', 'application/json', 'error'),
  }
  const { invoke, came, posted } = page(async (to) => answers[to.slice(IPC.length)]!())
  for (const cmd of Object.keys(answers)) { invoke(cmd); await vi.waitUntil(() => came.length === Object.keys(answers).indexOf(cmd) + 1) }
  expect(came.filter((_, i) => i !== 3)).toEqual([['ok', { a: [1, 'é'] }], ['ok', 'Grüße'], ['ok', null], ['error', 'NOT_HERE']])
  expect(came[3]![0]).toBe('ok')
  expect(Buffer.compare(Buffer.from(came[3]![1] as ArrayBuffer), Buffer.from(large))).toBe(0)
  await later()
  expect(posted).toEqual([])
})

test('where the channel is blocked every call goes the other way, the first at once', async () => {
  const { invoke, posted } = page(async () => { throw new TypeError('blocked') })
  invoke('one')
  await soon()
  expect(posted).toEqual(['one'])
  invoke('two')
  expect(posted).toEqual(['one', 'two'])
})

for (const cut of ['before its answer', 'in the middle of its answer']) {
  for (const cured of [true, false]) {
    test(`a call that a reload cuts off ${cut} ${cured ? 'is not sent again by the page that is gone, and is by one that lives on' : 'was sent again at once'}`, async () => {
      let breaks!: () => void
      const { invoke, came, posted } = page(async (to) => {
        if (to.endsWith('first')) return answer('1', 'application/json')
        if (cut === 'before its answer') return new Promise((_, no) => { breaks = () => no(new TypeError('Load failed')) })
        return answer(new ReadableStream({ start(way) { way.enqueue(new TextEncoder().encode('{"a"')); breaks = () => way.error(new TypeError('Load failed')) } }), 'application/json')
      }, cured)
      invoke('first')
      await vi.waitUntil(() => came.length === 1)
      invoke('send')
      await soon()
      breaks()
      // A page that is gone runs no timers: for it this moment is the last.
      await soon()
      expect(posted).toEqual(cured ? [] : ['send'])
      await later()
      expect(posted).toEqual(['send'])
      expect(came).toHaveLength(1)
    })
  }
}

test('what the page asks of others is not touched', async () => {
  const one = answer('x', 'text/plain')
  const { fetch } = page(async (to) => { if (to === '/gone') throw new TypeError('no'); return one })
  expect(await fetch('/client/state')).toBe(one)
  await expect(fetch('/gone')).rejects.toThrow('no')
})

for (const [first, then] of [['voice_open', 'voice_close'], ['voice_close', 'voice_open'], ['sign_in_page', 'sign_in_stop'], ['events_subscribe', 'events_subscribe'], ['set_focus', 'set_focus'], ['page_sends', 'page_sends']] as const) {
  test(`${first} that broke off is not sent again after a ${then} since`, async () => {
    let breaks: (() => void) | undefined
    const { invoke, came, posted } = page((to) => {
      if (!to.endsWith(first) || breaks) return Promise.resolve(answer('1', 'application/json'))
      return new Promise((_, no) => { breaks = () => no(new TypeError('Load failed')) })
    })
    invoke('hubs')
    await vi.waitUntil(() => came.length === 1)
    invoke(first)
    breaks!()
    await soon()
    invoke(then)
    await later()
    expect(posted).toEqual([])
    expect(came).toEqual([['ok', 1], ['ok', 1], ['ok', null]])
  })
}

// A sign-in that is waited for keeps its answer also when another one was refused meanwhile.
for (const [first, then] of [['voice_open', 'set_focus'], ['sign_in_page', 'sign_in_page'], ['sign_in_page', 'sign_in_next']] as const) {
  test(`${first} that broke off is sent again after a ${then} since`, async () => {
    let breaks: (() => void) | undefined
    const { invoke, came, posted } = page((to) => {
      if (!to.endsWith(first) || breaks) return Promise.resolve(answer('1', 'application/json'))
      return new Promise((_, no) => { breaks = () => no(new TypeError('Load failed')) })
    })
    invoke('hubs')
    await vi.waitUntil(() => came.length === 1)
    invoke(first)
    invoke(then)
    breaks!()
    await later()
    expect(posted).toEqual([first])
  })
}

test('every call that is held by its name is one the app has', () => {
  const lib = fs.readFileSync(path.join(import.meta.dirname, '../apps/desktop/src-tauri/src/lib.rs'), 'utf8')
  const held = /OVER = \{(.*?)\n  \}/s.exec(SCRIPT)![1]!.match(/[a-z_]+/g)!
  const has = /generate_handler!\[(.*?)\n    \]/s.exec(lib)![1]!
  expect(held.filter((cmd) => !new RegExp(`\\b${cmd}\\b`).test(has))).toEqual([])
})

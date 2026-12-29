// The page's own line to the app (web/src/native.ts): the app has one receiver for each hub, whoever joined last, and its commands are
// taken in no set order. Here an app that does not read which line a goodbye names: it ends whatever line stands there.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

type Call = { cmd: string; args: any }
let app: { calls: Call[]; receiver?: number; goodbye: () => Promise<unknown> }
let told: Map<number, (raw: unknown) => void>
const says = (t: string, index = 0) => told.get(app.receiver!)?.({ index, message: { t, d: {} } })
const joins = () => app.calls.filter((c) => c.cmd === 'events_subscribe')
const goodbyes = () => app.calls.filter((c) => c.cmd === 'events_unsubscribe')
const soon = (ms = 30) => new Promise<void>((r) => setTimeout(r, ms))

beforeEach(() => {
  vi.resetModules()
  told = new Map()
  app = { calls: [], goodbye: () => Promise.resolve() }
  let ids = 0
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('location', { origin: 'hub://localhost', search: '', pathname: '/', hash: '' })
  vi.stubGlobal('fetch', async () => new Response('{}'))
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (heard: (raw: unknown) => void) => { told.set(++ids, heard); return ids },
    unregisterCallback: () => {},
    invoke: async (cmd: string, args: any) => {
      app.calls.push({ cmd, args })
      if (cmd === 'events_subscribe') app.receiver = args.channel.id
      if (cmd === 'events_unsubscribe') { await app.goodbye(); app.receiver = undefined }
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

async function connect(online = vi.fn()) {
  const { connectNativeEvents } = await import('../web/src/native.ts' as string) as { connectNativeEvents: (event: () => void, open: () => void, online: (is: boolean) => void) => () => void }
  return { online, close: connectNativeEvents(() => {}, () => {}, online) }
}

test('a page that lets its line go and joins again at once has one, however late the app takes the goodbye', async () => {
  const one = await connect()
  await soon()
  app.goodbye = () => soon(80)
  one.close()
  const two = await connect()
  await soon(200)
  expect(joins()).toHaveLength(2)
  expect(app.receiver).toBe(joins()[1]!.args.channel.id)
  says('HELLO')
  expect(two.online).toHaveBeenCalledWith(true)
  expect(one.online).not.toHaveBeenCalled()
})

test('a goodbye that is never answered keeps nobody from joining', async () => {
  const one = await connect()
  await soon()
  app.goodbye = () => new Promise(() => {})
  one.close()
  await connect()
  await vi.waitUntil(() => joins().length === 2, 1500)
})

test('a goodbye names the line it ends', async () => {
  const one = await connect()
  await soon()
  one.close()
  await soon()
  expect(goodbyes().map((c) => c.args)).toEqual([{ line: joins()[0]!.args.channel.id }])
})

test('one that never joined says no goodbye: the line of the script in the head is there for the next', async () => {
  const heard: unknown[] = [], ahead: any = { heard, id: 77 }
  told.set(77, (raw) => ahead.take ? ahead.take(raw) : heard.push(raw))
  vi.stubGlobal('lineAhead', ahead)
  app.receiver = 77
  const one = await connect()
  one.close()
  const two = await connect()
  await soon()
  expect(app.receiver).toBe(77)
  says('HELLO')
  expect(two.online).toHaveBeenCalledWith(true)
  two.close()
  await soon()
  expect(goodbyes().map((c) => c.args)).toEqual([{ line: 77 }])
})

// Drive the shipped worker with in-memory responses. No browser profile, service or push.
import fs from 'node:fs'
import vm from 'node:vm'
import { expect, test } from 'vitest'

const origin = 'https://fixture.invalid'
const root = (id: string) => `<script type="module" crossorigin src="/assets/index-${id}.js"></script><link rel="stylesheet" href="/assets/index-${id}.css">`
const html = (id: string) => new Response(root(id), { headers: { 'content-type': 'text/html' } })
const file = (name: string) => new Response(name, { headers: { 'content-type': name.endsWith('.js') ? 'text/javascript' : 'text/css' } })
const worker = fs.readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8')

function fixture() {
  const key = (r: string | Request) => new URL(typeof r === 'string' ? r : r.url, origin).href
  const saved = new Map<string, Response>()
  const put = (r: string | Request, v: Response) => { saved.set(key(r), v.clone()) }
  const seed = (id: string) => {
    for (const ext of ['js', 'css']) {
      const path = `/assets/index-${id}.${ext}`
      put(path, file(path))
    }
  }
  seed('previous'); seed('obsolete'); put('/', html('previous'))
  const lazy = '/assets/reader-shared.js'
  put(lazy, file(lazy))
  let interrupt = false
  const cache = {
    match: async (r: Request | string) => saved.get(key(r))?.clone(),
    keys: async () => [...saved.keys()].map(url => new Request(url)),
    delete: async (r: Request | string) => saved.delete(key(r)),
    put: async (r: Request | string, v: Response) => {
      if (interrupt && key(r) === key('/')) throw new Error('quota')
      put(r, v)
    },
    addAll: async (paths: string[]) => { for (const path of paths) put(path, path === '/' ? html('candidate') : file(path)) },
  }
  const names = new Set(['vocorum-shell-v6', 'vocorum-shell-v7', 'vocorum-share', 'other-offline'])
  const caches = { open: async () => cache, match: cache.match, keys: async () => [...names], delete: async (n: string) => names.delete(n) }
  const clients: object[] = [{ id: 'here' }], opened: string[] = []
  const callbacks = new Map<string, (e: object) => void>()
  const self = {
    location: new URL(origin), skipWaiting: async () => {}, clients: { matchAll: async () => clients, claim: async () => {}, openWindow: async (url: string) => void opened.push(url) },
    addEventListener: (event: string, cb: (e: object) => void) => callbacks.set(event, cb),
  }
  let network: Response | Promise<Response> | undefined
  const fetch = async () => { if (!network) throw new Error('offline'); return (await network).clone() }
  vm.runInNewContext(worker, { self, fetch, caches, Request, Response, URL, navigator: {}, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms / 100), clearTimeout })
  async function send(path: string, body?: Response | Promise<Response>, type = 'fetch') {
    network = body
    let result: Promise<Response> | undefined
    const work: Promise<unknown>[] = []
    callbacks.get(type)!({
      request: { url: key(path), mode: new URL(path, origin).pathname === '/' ? 'navigate' : 'cors', method: 'GET' },
      clientId: 'here', resultingClientId: 'here',
      waitUntil: (p: Promise<unknown>) => work.push(p), respondWith: (p: Promise<Response>) => { result = p },
    })
    const response = await result
    await Promise.all(work)
    return response?.text()
  }
  const press = async (data: object) => {
    const work: Promise<unknown>[] = []
    callbacks.get('notificationclick')!({ notification: { close: () => {}, data }, waitUntil: (p: Promise<unknown>) => work.push(p) })
    await Promise.all(work)
  }
  return { press, opened, send, clients, names, seed, put, has: (path: string) => saved.has(key(path)), lazy, interrupt: () => { interrupt = true } }
}

test('a hub that says nothing at all opens on what is kept, and an answer that comes in time is taken', async () => {
  const { send, lazy } = fixture()
  const late = (body: Response, ms: number) => new Promise<Response>((done) => setTimeout(done, ms, body))
  expect(await send('/', late(html('candidate'), 400))).toBe(root('previous'))
  expect(await send('/', late(html('candidate'), 5))).toBe(root('candidate'))
  // Nothing is kept of the theme yet: its answer is waited for.
  expect(await send('/theme.js', late(new Response('light'), 100))).toBe('light')
  expect(await send('/theme.js', late(new Response('dark'), 400))).toBe('light')
  expect(await send('/client/state', late(new Response('{}'), 1))).toBeUndefined()
  expect(await send(lazy)).toBe(lazy)
})

test('an interrupted navigation leaves the last working shell available offline', async () => {
  const { send } = fixture()
  expect(await send('/', html('candidate'))).toBe(root('candidate'))
  await send('/assets/index-candidate.js', file('main.js'))
  expect(await send('/')).toBe(root('previous'))
})

test('a notice can boot the last complete shell through transient upgrade failures without masking denials', async () => {
  const { send } = fixture()
  const target = '/?channel=101&message=102'
  await send('/', html('candidate'))
  await send('/assets/index-candidate.js', file('main.js'))
  await send('/assets/index-candidate.css', new Response('not ready', { status: 503 }))
  for (const status of [502, 503, 504]) expect(await send(target, new Response('updating', { status }))).toBe(root('previous'))
  for (const status of [401, 403, 404]) expect(await send(target, new Response('denied', { status }))).toBe('denied')
  expect(await send(target)).toBe(root('previous'))
  expect(await send('/client/state')).toBeUndefined()
  await send(target, html('candidate'))
  await send('/assets/index-candidate.css', file('main.css'))
  expect(await send(target)).toBe(root('candidate'))
})

test('retire old entry pairs only after both new boot files are cached', async () => {
  const { send, has, lazy } = fixture()
  await send('/', html('candidate'))
  await send('/assets/index-candidate.css', file('main.css'))
  await send('/assets/index-candidate.js', file('main.js'))
  expect(await send('/')).toBe(root('candidate'))
  for (const ext of ['js', 'css']) {
    expect(has(`/assets/index-candidate.${ext}`)).toBe(true)
    expect(has(`/assets/index-previous.${ext}`)).toBe(true)
    expect(has(`/assets/index-obsolete.${ext}`)).toBe(false)
  }
  expect(has(lazy)).toBe(true)
})

// Every version brings some thirty of them, and the browser keeps what nobody takes away.
test('the parts of an older build go with it: those of the new one and of the one before stay, and so does what is no program', async () => {
  const { send, has, put } = fixture()
  const page = (id: string, parts: string) => new Response(`<meta name="parts" content="${parts}">${root(id)}`, { headers: { 'content-type': 'text/html' } })
  put('/', page('previous', '/assets/Settings-b.js /assets/reader.css'))
  for (const path of ['/assets/Settings-a.js', '/assets/Settings-b.js', '/assets/reader.css', '/assets/sound.mp3']) put(path, file(path))
  await send('/', page('candidate', '/assets/Settings-c.js'))
  await send('/assets/Settings-c.js', file('Settings.js'))
  for (const ext of ['css', 'js']) await send(`/assets/index-candidate.${ext}`, file(`main.${ext}`))
  expect(await send('/')).toContain('index-candidate')
  expect(['a.js', 'b.js', 'c.js'].map((name) => has(`/assets/Settings-${name}`))).toEqual([false, true, true])
  expect([has('/assets/reader.css'), has('/assets/sound.mp3'), has('/assets/index-obsolete.js')]).toEqual([true, true, false])
})

test('a part the hub has no more is not kept as the page it answers with instead', async () => {
  const { send, has } = fixture()
  await send('/assets/Settings-gone.js', html('candidate'))
  expect(has('/assets/Settings-gone.js')).toBe(false)
})

test('the parts of the first page are kept once the worker is there, also those the page asked for before it', async () => {
  const { send, has, put } = fixture()
  put('/', new Response('<meta name="parts" content="/assets/Settings-a.js /assets/Help-a.js">', { headers: { 'content-type': 'text/html' } }))
  await send('/', undefined, 'activate')
  expect([has('/assets/Settings-a.js'), has('/assets/Help-a.js')]).toEqual([true, true])
})

test('an older window can still need a third entry pair', async () => {
  const { clients, seed, send, has } = fixture()
  clients.push({ id: 'older' })
  seed('candidate')
  await send('/', html('candidate'))
  expect(await send('/')).toBe(root('candidate'))
  expect(has('/assets/index-obsolete.js')).toBe(true)
})

test('an install cannot overwrite a working root and activation preserves other caches', async () => {
  const { send, names } = fixture()
  await send('/', undefined, 'install')
  await send('/', undefined, 'activate')
  expect(await send('/')).toBe(root('previous'))
  expect(names.has('vocorum-share')).toBe(true)
  expect(names.has('other-offline')).toBe(true)
})

test('activation retires the shell cache of an older worker and nothing else', async () => {
  const { send, names } = fixture()
  await send('/', undefined, 'activate')
  expect([...names].sort()).toEqual(['other-offline', 'vocorum-share', 'vocorum-shell-v7'])
  expect(await send('/')).toBe(root('previous'))
})

test('a late older navigation cannot undo the newest complete revision', async () => {
  const { send, seed } = fixture()
  seed('newest')
  seed('delayed')
  let finish!: (value: Response) => void
  const late = send('/', new Promise<Response>(resolve => { finish = resolve }))
  await send('/', html('newest'))
  finish(html('delayed'))
  await late
  expect(await send('/')).toBe(root('newest'))
})

test('a failed pointer write keeps the last root and its dependencies', async () => {
  const { send, seed, interrupt, has } = fixture()
  seed('candidate')
  interrupt()
  await send('/', html('candidate'))
  expect(await send('/')).toBe(root('previous'))
  expect(has('/assets/index-previous.js')).toBe(true)
})

test('an HTML error page returned as a script is not a usable boot file', async () => {
  const { send, has } = fixture()
  await send('/', html('candidate'))
  await send('/assets/index-candidate.css', file('main.css'))
  await send('/assets/index-candidate.js', html('error'))
  expect(await send('/')).toBe(root('previous'))
  expect(has('/assets/index-candidate.js')).toBe(false)
})

test('a pressed alert goes to his own window; the one that looks at what a guest sees becomes his again', async () => {
  const { press, clients, opened } = fixture(), did: string[] = []
  const at = (path: string, goes = true) => {
    const w = { url: origin + path, postMessage: () => did.push(`told ${path}`), focus: async () => did.push(`front ${path}`), navigate: async (url: string) => { if (!goes) throw new TypeError('not ours'); did.push(`${path} to ${url}`); return w } }
    return w
  }
  const alert = { channel_id: '1', message_id: '2', url: '/#/c/1/2' }
  clients.splice(0, 1, at('/view-as/5?at='), at('/#/c/9'))
  await press(alert)
  expect(did.splice(0)).toEqual(['told /#/c/9', 'front /#/c/9'])
  clients.splice(0, 2, at('/view-as/5?at='))
  await press(alert)
  expect(did.splice(0)).toEqual([`/view-as/5?at= to ${origin}/#/c/1/2`, 'front /view-as/5?at='])
  clients.splice(0, 1, at('/view-as/5?at=', false))
  await press(alert)
  expect([did, opened]).toEqual([[], [`${origin}/#/c/1/2`]])
})

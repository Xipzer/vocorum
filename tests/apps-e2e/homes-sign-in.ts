// An AI maker's sign-in for one of his computers, opened by the app (homes.ts --sign-in; sign_in.rs). The maker is made up,
// and his browser is never opened: what the app would open is written down, and curl on the same computer goes where the
// maker would send the browser. On an iPhone the app shows Safari's page itself: there a maker stands on the Mac's loopback,
// and its first answers come by that page.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Kit, Page } from './homes.ts'

/** A folder for the front of PATH, with the program the app hands its links to on Linux. */
export function browserIn(dir: string) {
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${dir}/opened'\n`, { mode: 0o755 })
  return { bin, opened: () => (fs.existsSync(`${dir}/opened`) ? fs.readFileSync(`${dir}/opened`, 'utf8').trim().split('\n') : []) }
}

const STATE = 'a-made-up-state'
/** What may stand in no file and no log. */
export const SECRET = `${STATE}|CODE-ONE|CODE-TWO|maker\\.example`

export type Maker = { port: number; visits: string[]; again: boolean[]; approves(): void; close(): void }
/** The maker, with the hub's certificate. With `says` in the address it answers at once, else when it `approves` the last one. */
export async function makerAt(files: { key: string; cert: string }): Promise<Maker> {
  const visits: string[] = [], again: boolean[] = []
  let approves = () => {}
  const server = https.createServer({ key: fs.readFileSync(files.key), cert: fs.readFileSync(files.cert) }, (request, response) => {
    const url = new URL(request.url!, 'https://maker.example')
    if (url.pathname !== '/authorize') return void response.writeHead(404).end()
    visits.push(url.href)
    again.push(Boolean(request.headers.cookie?.includes('kept=1')))
    const answer = (says: string) => {
      const back = `${url.searchParams.get('redirect_uri')}?${says}&state=${url.searchParams.get('state')}`
      response.writeHead(302, { location: back, 'set-cookie': 'kept=1; Path=/; Secure; HttpOnly; SameSite=Lax' }).end()
    }
    const says = url.searchParams.get('says')
    if (says) answer(says)
    else approves = () => answer('code=CODE-ONE')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as AddressInfo).port, visits, again, approves: () => approves(), close() { server.closeAllConnections(); server.close() } }
}

// Not asked for here: the app may be on another computer, and one that listened a moment ago is not free at once everywhere.
const used = new Set<number>()
export const newPort = () => { for (;;) { const port = 20_000 + Math.floor(Math.random() * 12_000); if (!used.has(port)) { used.add(port); return port } } }
const page = (port: number, { state = STATE, says }: { state?: string; says?: string } = {}) => `https://maker.example/authorize?${new URLSearchParams({ response_type: 'code', redirect_uri: `http://127.0.0.1:${port}/auth/callback`, state, ...(says ? { says } : {}) })}`

/** He goes to another app, or presses the side button, and comes back. */
type Phone = { ready: () => Promise<unknown>; leaves: (locks: boolean) => Promise<unknown>; back: (locked: boolean) => Promise<unknown>; done: () => unknown }
type More = { maker: Maker | null; opened: () => string[]; curl: string[]; trust: () => unknown; hands: ((test: string, env?: string) => Promise<string>) | null; phone: Phone | null; picture: (name: string) => unknown; logOut: (page: Page) => Promise<unknown>; written: () => string }
export async function signIn({ A, B, on, until, state, list, seen, sleep, check, open, stop, signedIn, maker, opened, curl, trust, hands, phone, picture, logOut, written }: Kit & More) {
  type Said = { v?: Record<string, unknown>; e?: string }
  const invoke = (at: Page, cmd: string, args: object = {}) => on<Said>(at, `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => ({ v }), (e) => ({ e: String(e) }))`)
  // Its answer comes when the maker's does, so the page keeps it until it is asked for.
  const begin = (at: Page, cmd: string, args: object) => on(at, `(window.__s = null, window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => { window.__s = { v } }, (e) => { window.__s = { e: String(e) } }), 1)`)
  const said = (at: Page) => until('its answer', () => on<Said>(at, 'window.__s'), 20)
  const has = (at: Page) => on<boolean>(at, `fetch('/app/info').then((r) => r.json()).then((i) => i.features.includes('sign-in-page'))`)
  /** The browser, on the computer the app is on. Status 0: nobody listens. */
  const get = (port: number, target: string) => new Promise<{ status: number; location: string | null; body: string }>((resolve) => {
    const [program, ...first] = curl, url = `http://127.0.0.1:${port}${target}`
    execFile(program!, [...first, '-q', '--noproxy', program === 'ssh' ? "'*'" : '*', '-s', '-i', '--max-time', '20', program === 'ssh' ? `'${url}'` : url], { encoding: 'utf8' }, (_, out) => {
      const [head = '', body = ''] = out.split('\r\n\r\n')
      resolve({ status: Number(head.split(' ')[1] ?? 0), location: /^location: (.*?)\r?$/im.exec(head)?.[1] ?? null, body })
    })
  })
  const answer = (port: number, query: string) => get(port, `/auth/callback?${query}`)
  const heard = async (port: number) => (await get(port, '/')).status === 404
  const opens = async (at: Page, port: number) => {
    const before = opened().length
    await begin(at, 'sign_in_page', { url: page(port), computer: 'garden-pc' })
    await until('the browser', () => opened().length === before + 1, 20)
    assert.equal(opened().at(-1), page(port))
  }
  /** The page loads anew: a call that broke has it use Tauri's other way until then. */
  const anew = async () => {
    await on('own', '(setTimeout(() => location.reload(), 50), 1)')
    await sleep(3000)
    await signedIn()
  }
  /** The page notes when the web view breaks one of its calls for a sign-in off, and can have it do so. */
  const breaks = () => on('own', `(() => {
    if (window.__break) return window.__broke = null, 1
    const send = window.fetch
    window.__broke = null
    window.__break = () => {}
    window.fetch = (to, init) => {
      if (!String(to).includes('sign_in_')) return send(to, init)
      const line = new AbortController(), sent = send(to, { ...init, signal: line.signal })
      window.__break = () => line.abort()
      sent.catch((e) => { window.__broke = String(e) })
      return sent
    }
    return 1
  })()`)
  const refusedAt = async (at: Page, why: string) => {
    const [port, before] = [newPort(), opened().length]
    assert.deepEqual(await invoke(at, 'sign_in_page', { url: page(port), computer: 'garden-pc' }), { e: why })
    assert.deepEqual(await invoke(at, 'sign_in_next', { url: page(port), computer: 'garden-pc' }), { e: why })
    await sleep(500)
    assert.deepEqual([opened().length, await heard(port)], [before, false], 'nothing opens and nobody listens')
  }

  if (maker) {
    trust()
    await check("Safari's page brings both answers in one tab, and closes", async () => {
      const [one, two] = [newPort(), newPort()]
      const first = page(one, { says: 'code=CODE-ONE' }), second = page(two, { says: 'code=CODE-TWO' })
      await begin('own', 'sign_in_page', { url: first, computer: 'garden-pc' })
      assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${one}/auth/callback?code=CODE-ONE&state=${STATE}` } })
      // The page beneath has to be awake for this: the tab waits five seconds.
      await begin('own', 'sign_in_next', { url: second, computer: 'shed-pc' })
      picture('1-between')
      assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${two}/auth/callback?code=CODE-TWO&state=${STATE}` } })
      assert.deepEqual([maker.visits, maker.again], [[first, second], [false, true]], 'the maker knows him the second time')
      picture('2-approved')
      await sleep(9000)
      picture('3-closed')
    })
    await check('he says no there, and he stops it while the page stands', async () => {
      const [one, two] = [newPort(), newPort()]
      await begin('own', 'sign_in_page', { url: page(one, { says: 'error=access_denied' }), computer: 'garden-pc' })
      assert.deepEqual(await said('own'), { v: { refused: true, address: `http://127.0.0.1:${one}/auth/callback?error=access_denied&state=${STATE}` } })
      await sleep(3000)
      await opens('own', two)
      picture('4-stands')
      await invoke('own', 'sign_in_stop')
      assert.deepEqual(await said('own'), { v: { ended: 'stopped' } })
      await sleep(2000)
      picture('5-stopped')
    })
  }

  // For the maker's code, in his mail say. iOS lets the whole app sleep then, its page and Safari's too.
  if (maker && phone) {
    await phone.ready()
    for (const locks of [false, true]) for (const when of ['while he is away', 'once he is back'] as const) {
      await check(`${locks ? 'the phone locked' : 'in another app'} for half a minute, the maker approves ${when}: the answer comes`, async () => {
        const port = newPort()
        await breaks()
        await opens('own', port)
        const before = opened().length
        await phone.leaves(locks)
        await sleep(20_000)
        if (when === 'while he is away') maker.approves()
        await sleep(10_000)
        await phone.back(locks)
        await until('our page', () => on('own', '1'), 30)
        const cut = await on<string>('own', 'window.__broke')
        if (when === 'once he is back') maker.approves()
        assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${port}/auth/callback?code=CODE-ONE&state=${STATE}` } })
        assert.equal(opened().length, before, 'nothing opens again')
        picture(`6-${locks ? 'locked' : 'away'}-${when === 'once he is back' ? 'after' : 'during'}`)
        await sleep(9000)
        return `his page's call ${cut ? `broke (${cut}) and went once more` : 'stood'}`
      })
      await anew()
    }
    phone.done()
  }

  // An iPad (VOCORUM_E2E_DEVICE): what only it does, and what needs a finger. The rest is the iPhone's.
  if (hands) {
    await check("the iPad turned while Safari's page stands: ours beneath turns too, and the answer is heard", async () => {
      const port = newPort(), upright = (await state('own'))!.size
      assert.ok(upright[0] < upright[1])
      await opens('own', port)
      await hands('testHold', 'TEST_RUNNER_HOLD=left')
      picture('6-turned')
      await until('our page turned', async () => { const { size } = (await state('own'))!; return size[0] > size[1] })
      const tab = answer(port, `code=CODE-ONE&state=${STATE}`)
      assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${port}/auth/callback?code=CODE-ONE&state=${STATE}` } })
      assert.ok((await tab).body.includes('Approved for garden-pc.'))
      await sleep(3000)
      picture('7-turned-closed')
      await hands('testHold', 'TEST_RUNNER_HOLD=upright')
      await until('our page upright again', async () => String((await state('own'))!.size) === String(upright))
      picture('8-upright')
    })
    await check("he closes Safari's page with a finger", async () => {
      const [port, next] = [newPort(), newPort()]
      await opens('own', port)
      const pressed = await hands('testDone')
      picture('9-finger')
      if (!pressed) { await invoke('own', 'sign_in_stop'); return 'left out, no button to close it was found' }
      assert.deepEqual(await said('own'), { v: { closed: true } })
      assert.equal(await heard(port), false)
      // Our page opens the next one in the moment it hears of that, while iOS still closes the first.
      await on('own', `(window.__s = null, ((ask) => ask(${JSON.stringify(page(port))}).then(() => ask(${JSON.stringify(page(next))})).then((v) => { window.__s = { v } }, (e) => { window.__s = { e: String(e) } }))((url) => window.__TAURI_INTERNALS__.invoke('sign_in_page', { url, computer: 'garden-pc' })), 1)`)
      await until('the browser', () => opened().at(-1) === page(port), 20)
      assert.ok(await hands('testDone'))
      picture('10-next')
      assert.deepEqual([await on('own', 'window.__s'), await heard(next), opened().at(-1)], [null, true, page(next)])
      await invoke('own', 'sign_in_stop')
    })
    return
  }

  await check('two computers in one tab: each answer comes to the page whole', async () => {
    assert.equal(await has('own'), true)
    const [one, two] = [newPort(), newPort()]
    await opens('own', one)
    assert.equal((await answer(one, 'code=x&state=another')).status, 404)
    assert.equal((await get(one, '/favicon.ico')).status, 404)
    const tab = answer(one, `code=CODE-ONE&state=${STATE}&client_id=z`)
    assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${one}/auth/callback?code=CODE-ONE&state=${STATE}&client_id=z` } })
    const before = opened().length
    await begin('own', 'sign_in_next', { url: page(two), computer: 'shed <b>pc</b>' })
    const sent = await tab
    // In a Simulator the made-up maker has another address (e2e.rs).
    assert.deepEqual([sent.status, sent.location?.split('?')[1], opened().length], [302, page(two).split('?')[1], before])
    const last = answer(two, `code=CODE-TWO&state=${STATE}`)
    assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${two}/auth/callback?code=CODE-TWO&state=${STATE}` } })
    assert.deepEqual([await heard(one), await heard(two)], [false, false])
    assert.ok((await last).body.includes('>Approved for shed &lt;b&gt;pc&lt;/b&gt;. Back to Vocorum.</p>'))
  })

  await check('he says no there, he stops it, he begins another, and the page loads anew', async () => {
    const [one, two, three] = [newPort(), newPort(), newPort()]
    await opens('own', one)
    assert.ok((await answer(one, `error=access_denied&state=${STATE}`)).body.includes('Not approved.'))
    assert.equal((await said('own')).v!['refused'], true)
    await opens('own', one)
    await invoke('own', 'sign_in_stop')
    assert.deepEqual(await said('own'), { v: { ended: 'stopped' } })
    // At once: on an iPhone the page he stopped is still closing.
    await on('own', `(window.__over = null, window.__first = window.__TAURI_INTERNALS__.invoke('sign_in_page', ${JSON.stringify({ url: page(two), computer: 'garden-pc' })}).catch((e) => ({ e: String(e) })), window.__first.then((over) => { window.__over = over }), 1)`)
    await until('it listens', async () => {
      if (await heard(two)) return true
      throw new Error(`the app said ${JSON.stringify(await on('own', 'window.__over'))}`)
    }, 20)
    // It listens before its page is there, which may come up only now: the third takes its place all the same.
    await begin('own', 'sign_in_page', { url: page(three), computer: 'garden-pc' })
    await until('the third page', () => opened().at(-1) === page(three), 20)
    assert.deepEqual(await on('own', 'window.__first'), { ended: 'replaced' })
    assert.deepEqual([await heard(two), await heard(three)], [false, true])
    const before = opened().length
    // Tauri says so where it sends a call once more (calls.rs): the page that is gone must not.
    await on('own', `(localStorage.removeItem('__again'), console.warn = (...said) => { if (String(said[0]).includes('postMessage')) localStorage.setItem('__again', 'yes') }, 1)`)
    await on('own', '(setTimeout(() => location.reload(), 50), 1)')
    await until('nobody listens for a page that is gone', async () => !(await heard(three)), 20)
    await signedIn()
    await sleep(3000)
    assert.equal(await on('own', `localStorage.getItem('__again')`), null, 'the call it waited for was sent again')
    // Large on its way, and refused.
    assert.deepEqual(await on('own', `window.__TAURI_INTERNALS__.invoke('sign_in_page', { url: 'x'.repeat(8_000_000), computer: 'garden-pc' }).then(() => null, String)`), 'NOT_A_SIGN_IN')
    // Tauri sends the call the reload cut off once more: the app does not open the page for that.
    await sleep(3000)
    assert.deepEqual([opened().length, await heard(three)], [before, false], 'nothing opens again')
  })

  await check('he opens the same page again while it is waited for: it opens', async () => {
    const port = newPort()
    await opens('own', port)
    await opens('own', port)
    assert.equal(await heard(port), true)
    await invoke('own', 'sign_in_stop')
  })

  await check('he takes more than a minute at the maker: the answer comes all the same', async () => {
    const port = newPort(), before = opened().length
    await opens('own', port)
    await sleep(75_000)
    assert.deepEqual([await on('own', 'window.__s'), opened().length], [null, before + 1])
    const tab = answer(port, `code=CODE-ONE&state=${STATE}`)
    assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${port}/auth/callback?code=CODE-ONE&state=${STATE}` } })
    assert.ok((await tab).body.includes('Approved for garden-pc.'))
  })

  for (const cmd of ['sign_in_page', 'sign_in_next']) {
    await check(`the web view breaks the call off and the page lives on: the answer comes all the same (${cmd})`, async () => {
      const [one, two] = [newPort(), newPort()], came = (port: number) => ({ v: { address: `http://127.0.0.1:${port}/auth/callback?code=CODE-ONE&state=${STATE}` } })
      await breaks()
      await opens('own', one)
      let port = one
      if (cmd === 'sign_in_next') {
        const tab = answer(one, `code=CODE-ONE&state=${STATE}`)
        assert.deepEqual(await said('own'), came(one))
        await begin('own', cmd, { url: page(port = two), computer: 'shed-pc' })
        assert.equal((await tab).status, 302)
      }
      const before = opened().length
      await on('own', '(window.__break(), 1)')
      await until('it broke', () => on('own', 'window.__broke'))
      await sleep(2000)
      assert.deepEqual([await on('own', 'window.__s'), await heard(port), opened().length], [null, true, before], 'it is waited for, and nothing opens again')
      const tab = answer(port, `code=CODE-ONE&state=${STATE}`)
      assert.deepEqual(await said('own'), came(port))
      assert.ok((await tab).body.includes('Approved for '))
      // "Open again" too, from a page whose calls all go the other way now.
      const again = newPort()
      await opens('own', again)
      await opens('own', again)
      await invoke('own', 'sign_in_stop')
    })
    await anew()
  }

  await check('only a maker the app knows, only back to this device', async () => {
    const before = opened().length, port = newPort()
    for (const url of [page(port).replace('maker.example', 'example.com'), page(port).replace('https:', 'http:'), page(80), page(port).replace('127.0.0.1', 'example.com'), page(port, { state: '' })]) {
      assert.deepEqual(await invoke('own', 'sign_in_page', { url, computer: 'garden-pc' }), { e: 'NOT_A_SIGN_IN' }, url)
    }
    assert.equal(opened().length, before)
  })

  await check('another program has the port: the page is opened, and the app says so', async () => {
    // The hub's own, which the app reaches on its loopback on every system.
    await opens('own', A.ports[0]!)
    assert.deepEqual(await said('own'), { v: { taken: true } })
    await invoke('own', 'sign_in_stop')
  })

  await check("a friend's hub beside his own: its page has not the word, and opens nothing", async () => {
    assert.deepEqual(await invoke('own', 'hub_add', { link: await B.link('of B'), name: 'Bob' }), { v: null })
    await until('the further hub signed in', async () => (await state('further'))?.text.includes('work'), 60)
    assert.equal(await has('further'), false)
    await refusedAt('further', 'NOT_HERE')
    // His own, behind it.
    await refusedAt('own', 'NOT_IN_FRONT')
    // Nor does it stop his.
    await invoke('further', 'hub_show', { id: 'own' })
    await until('his own in front', async () => (await seen('own')) === 'visible')
    const port = newPort()
    await opens('own', port)
    await invoke('further', 'sign_in_stop')
    assert.equal(await heard(port), true)
    await invoke('own', 'sign_in_stop')
  })

  await check('the call breaks off while the other hub is in front: his own still gets the answer', async () => {
    const port = newPort()
    await breaks()
    await opens('own', port)
    await invoke('own', 'hub_show', { id: (await list()).find((h) => !h.own)!.id })
    await until('the other one in front', async () => (await seen('further')) === 'visible')
    // Nor does a call that is refused take its place, the other hub's or his own.
    await refusedAt('further', 'NOT_HERE')
    await on('own', '(window.__waits = window.__break, 1)')
    await refusedAt('own', 'NOT_IN_FRONT')
    await on('own', '(window.__waits(), 1)')
    await until('it broke', () => on('own', 'window.__broke'))
    await sleep(1000)
    assert.deepEqual([await on('own', 'window.__s'), await heard(port)], [null, true])
    const tab = answer(port, `code=CODE-ONE&state=${STATE}`)
    assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${port}/auth/callback?code=CODE-ONE&state=${STATE}` } })
    await tab
    await invoke('further', 'hub_show', { id: 'own' })
    await until('his own in front', async () => (await seen('own')) === 'visible')
    await anew()
  })

  await check("his own left and only the friend's there: still not, also at the next start", async () => {
    await logOut('own')
    await until('the other one shows', async () => (await seen('further')) === 'visible')
    for (const again of [false, true]) {
      if (again) { await stop(); await open(true); await until('the other one shows', async () => { const r = await state('further'); return r?.seen === 'visible' && r.text.includes('work') }, 60) }
      assert.equal(await has('further'), false)
      await refusedAt('further', 'NOT_HERE')
    }
  })

  // What a device knows of a hub it is paired with is the link's address and certificate, and those are the same for its owner
  // and for a friend. The place of the first hub is all there is to go by.
  await check('a hub paired in the first place counts as his own, whosever it is', async () => {
    await logOut('further')
    await until('the first page', async () => (await seen('own')) === 'visible')
    assert.equal((await invoke('own', 'pair', { link: await B.link('of B, first') }))!.e, undefined)
    await until('signed in', async () => (await list()).length === 1 && (await B.devices()).length === 1)
    assert.equal(await has('own'), true)
  })

  await check('nothing of an address is written down', async () => {
    const all = written()
    assert.ok(all.length > 0)
    assert.equal(new RegExp(SECRET).exec(all)?.[0], undefined)
  })
}

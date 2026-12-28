// An AI maker's sign-in for one of his computers, opened by the app (homes.ts --sign-in, Linux; sign_in.rs). The maker is made
// up, and so is the browser: a program in the place of the desktop's opener writes down what it is given, and the test
// goes where the maker would send it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { Kit, Page } from './homes.ts'

/** A folder for the front of PATH, with the program the app hands its links to. */
export function browserIn(dir: string) {
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${dir}/opened'\n`, { mode: 0o755 })
  return { bin, opened: () => (fs.existsSync(`${dir}/opened`) ? fs.readFileSync(`${dir}/opened`, 'utf8').trim().split('\n') : []) }
}

const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)) }) })
const STATE = 'a-made-up-state'
const page = (port: number, state = STATE) => `https://maker.example/authorize?${new URLSearchParams({ response_type: 'code', redirect_uri: `http://127.0.0.1:${port}/auth/callback`, state })}`

export async function signIn({ A, B, on, until, state, list, seen, sleep, check, open, stop, signedIn, opened, logOut, written }: Kit & { opened: () => string[]; logOut: (page: Page) => Promise<unknown>; written: () => string }) {
  type Said = { v?: Record<string, unknown>; e?: string }
  const invoke = (at: Page, cmd: string, args: object = {}) => on<Said>(at, `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => ({ v }), (e) => ({ e: String(e) }))`)
  // Its answer comes when the maker's does, so the page keeps it until it is asked for.
  const begin = (at: Page, cmd: string, args: object) => on(at, `(window.__s = null, window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => { window.__s = { v } }, (e) => { window.__s = { e: String(e) } }), 1)`)
  const said = (at: Page) => until('its answer', () => on<Said>(at, 'window.__s'), 10)
  const has = (at: Page) => on<boolean>(at, `fetch('/app/info').then((r) => r.json()).then((i) => i.features.includes('sign-in-page'))`)
  const get = (port: number, query: string) => fetch(`http://127.0.0.1:${port}/auth/callback?${query}`, { redirect: 'manual' })
  const heard = (port: number) => new Promise<boolean>((resolve) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true) }).once('error', () => resolve(false)) })
  const opens = async (at: Page, port: number) => {
    const before = opened().length
    await begin(at, 'sign_in_page', { url: page(port), computer: 'garden-pc' })
    await until('the browser', () => opened().length === before + 1, 10)
    assert.equal(opened().at(-1), page(port))
  }
  const refusedAt = async (at: Page, why: string) => {
    const [port, before] = [await freePort(), opened().length]
    assert.deepEqual(await invoke(at, 'sign_in_page', { url: page(port), computer: 'garden-pc' }), { e: why })
    assert.deepEqual(await invoke(at, 'sign_in_next', { url: page(port), computer: 'garden-pc' }), { e: why })
    await sleep(500)
    assert.deepEqual([opened().length, await heard(port)], [before, false], 'nothing opens and nobody listens')
  }

  await check('two computers in one tab: each answer comes to the page whole', async () => {
    assert.equal(await has('own'), true)
    const [one, two] = [await freePort(), await freePort()]
    await opens('own', one)
    assert.equal((await get(one, 'code=x&state=another')).status, 404)
    assert.equal((await fetch(`http://127.0.0.1:${one}/favicon.ico`)).status, 404)
    const tab = get(one, `code=CODE-ONE&state=${STATE}&client_id=z`)
    assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${one}/auth/callback?code=CODE-ONE&state=${STATE}&client_id=z` } })
    const before = opened().length
    await begin('own', 'sign_in_next', { url: page(two), computer: 'shed <b>pc</b>' })
    const on = await tab
    assert.deepEqual([on.status, on.headers.get('location'), opened().length], [302, page(two), before])
    const last = get(two, `code=CODE-TWO&state=${STATE}`)
    assert.deepEqual(await said('own'), { v: { address: `http://127.0.0.1:${two}/auth/callback?code=CODE-TWO&state=${STATE}` } })
    assert.deepEqual([await heard(one), await heard(two)], [false, false])
    assert.ok((await (await last).text()).includes('>Approved for shed &lt;b&gt;pc&lt;/b&gt;. Back to Vocorum.</p>'))
  })

  await check('he says no there, he stops it, he begins another, and the page loads anew', async () => {
    const [one, two, three] = [await freePort(), await freePort(), await freePort()]
    await opens('own', one)
    assert.ok((await (await get(one, `error=access_denied&state=${STATE}`)).text()).includes('Not approved.'))
    assert.equal((await said('own')).v!['refused'], true)
    await opens('own', one)
    await invoke('own', 'sign_in_stop')
    assert.deepEqual(await said('own'), { v: { ended: 'stopped' } })
    await on('own', `(window.__first = window.__TAURI_INTERNALS__.invoke('sign_in_page', ${JSON.stringify({ url: page(two), computer: 'garden-pc' })}), 1)`)
    await until('it listens', () => heard(two), 10)
    await opens('own', three)
    assert.deepEqual(await on('own', 'window.__first'), { ended: 'replaced' })
    assert.deepEqual([await heard(two), await heard(three)], [false, true])
    await on('own', '(setTimeout(() => location.reload(), 50), 1)')
    await until('nobody listens for a page that is gone', async () => !(await heard(three)), 15)
    await signedIn()
  })

  await check('only a maker the app knows, only back to this device', async () => {
    const before = opened().length, port = await freePort()
    for (const url of [page(port).replace('maker.example', 'example.com'), page(port).replace('https:', 'http:'), page(80), page(port).replace('127.0.0.1', 'example.com'), page(port, '')]) {
      assert.deepEqual(await invoke('own', 'sign_in_page', { url, computer: 'garden-pc' }), { e: 'NOT_A_SIGN_IN' }, url)
    }
    assert.equal(opened().length, before)
  })

  await check('another program has the port: the page is opened, and the app says so', async () => {
    const other = net.createServer().listen(0, '127.0.0.1')
    await new Promise((r) => other.once('listening', r))
    await opens('own', (other.address() as net.AddressInfo).port)
    assert.deepEqual(await said('own'), { v: { taken: true } })
    other.close()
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
    const port = await freePort()
    await opens('own', port)
    await invoke('further', 'sign_in_stop')
    assert.equal(await heard(port), true)
    await invoke('own', 'sign_in_stop')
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
    for (const word of [STATE, 'CODE-ONE', 'CODE-TWO', 'maker.example']) assert.ok(!all.includes(word), word)
  })
}

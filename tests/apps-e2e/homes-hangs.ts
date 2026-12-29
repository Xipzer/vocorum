// A page that stands still for good while he uses it is there again by itself, at the same chat (apps/desktop/src-tauri/src/hangs.rs), and one that
// only has long to do is left alone. The film is the real thing: WebKit's own pause of one that plays stops the whole page about once in a thousand
// times, so the first check takes some minutes. The page's own pause goes by another way (web/src/linux-media.ts): here it is WebKit's, as its bar's.
//   systemd-run --user --scope -p CPUQuota=200% node --import tsx tests/apps-e2e/homes.ts --platform linux --app <built with --features two-hubs> --hangs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Kit } from './homes.ts'
import { his } from './homes-away.ts'

const LOOP = `(async () => {
  const frame = document.createElement('iframe'), wait = (ms) => new Promise((r) => setTimeout(r, ms))
  document.body.append(frame)
  const { pause } = frame.contentWindow.HTMLMediaElement.prototype, box = document.createElement('div')
  box.style.cssText = 'position:fixed;inset:0;z-index:99999;pointer-events:none'
  document.body.append(box)
  window.__pauses = 0
  for (let i = 0; i < 4; i++) void (async () => {
    const film = document.createElement('video')
    Object.assign(film, { muted: true, loop: true, playsInline: true, src: URL.createObjectURL(window.__film) })
    film.style.width = '49%'
    box.append(film)
    for (;;) {
      await film.play().catch(() => {})
      await wait(Math.random() * 250)
      pause.call(film)
      window.__pauses++
      await wait(30 + Math.random() * 60)
    }
  })()
  return 1
})()`

export async function hangs(kit: Kit, phone: { ready(): Promise<void>; touch(): string; done(): string } | null, processes: () => { app: number; pages: number[] }, answersDialog: () => Promise<void>, sh: (script: string) => string) {
  const { A, work, on, until, state, sleep, check, signedIn } = kit
  const { box, messages } = his(kit, sh)
  // Beside the page's own buttons.
  const press = async () => void (phone ? phone.touch() : await on('press', ''))
  const send = () => on('own', `(document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })), 1)`)
  const said = () => A.hub.uiBundles.kept().filter((r) => r.status === 'stood-still').map((r) => r.reason ?? '')
  const lives = () => on<number>('own', '1').then((v) => v === 1, () => false)
  const film = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1680x1050:r=30:d=6', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1500k', '-f', 'webm', '-'], { maxBuffer: 1e8 }).toString('base64')
  const stops = async () => {
    await on('own', '(window.__parts = [], 1)')
    for (let i = 0; i < film.length; i += 400_000) await on('own', `(window.__parts.push('${film.slice(i, i + 400_000)}'), 1)`)
    await on('own', `(window.__film = new Blob([Uint8Array.from(atob(window.__parts.join('')), (c) => c.charCodeAt(0))], { type: 'video/webm' }), 1)`)
    await on('own', LOOP)
    let pauses = 0
    for (const end = Date.now() + 900_000; ; await sleep(1000)) {
      const now = await on<number>('own', 'window.__pauses').catch(() => null)
      if (now === null) return pauses
      pauses = now
      if (Date.now() > end) throw new Error(`the film stopped nothing in ${pauses} pauses`)
    }
  }
  // Messages stand at the hub's door until they are let in.
  const held: (() => void)[] = []
  let holds = false
  for (const server of (A.hub.privateListener as unknown as { servers: Server[] }).servers) {
    const emit = server.emit as (this: Server, what: string, ...rest: unknown[]) => boolean
    server.emit = function (this: Server, what: string, ...rest: unknown[]) {
      const go = () => emit.call(this, what, ...rest)
      const [asked] = rest as [IncomingMessage, ServerResponse]
      if (holds && what === 'request' && asked.method === 'POST' && /messages|sends/.test(asked.url ?? '')) return !!held.push(go)
      return go()
    } as Server['emit']
  }

  if (kit.linux) await check('a film stops the whole page as it is paused: it is there again by itself, at the same chat, with his draft and the message on its way', async () => {
    await box.write('on its way')
    holds = true
    await send()
    await until('the message at the hub’s door', () => held.length)
    await box.write('not sent yet')
    await sleep(1000)
    const was = (await state('own'))!.born
    const pauses = await stops()
    const began = Date.now()
    await press()
    await until('another page', async () => { const now = await state('own'); return now && now.born !== was }, 60)
    const took = Date.now() - began
    await signedIn()
    assert.equal(await on('own', 'location.hash'), `#/c/${work}`)
    await until('his draft', () => on('own', `document.querySelector('.composer textarea')?.value === 'not sent yet' ? 1 : 0`))
    holds = false
    for (const go of held.splice(0)) go()
    await until('the message', async () => (await messages('on its way')).length)
    await sleep(5000)
    assert.equal((await messages('on its way')).length, 1)
    await until('the hub to hear of it', () => said().some((reason) => /^loaded anew after 3\d s; at c; still for 3\d s, S futex/.test(reason)))
    assert.ok(!A.hub.uiBundles.kept().some((r) => r.status === 'page-lost'), 'counted as a page that was lost')
    assert.ok(took > 30_000, `after ${took} ms`)
    return `after ${pauses} pauses; ${(took / 1000).toFixed(1)} s from his press; ${said().join(' | ')}`
  })

  // Each has 45 seconds, with a press now and then, and is the same page afterwards. `stands`: it answers nothing all that time.
  const stays = async (stands: boolean, begins: () => Promise<unknown>, ends?: () => Promise<unknown>) => {
    const was = (await state('own'))!.born, from = said().length
    await begins()
    for (const end = Date.now() + 45_000; Date.now() < end; await sleep(5000)) {
      await press().catch(() => {})
      if (Date.now() < end - 15_000) assert.equal(await lives(), !stands, stands ? 'it answers' : 'it answers nothing')
    }
    await ends?.()
    await until('its answer', lives, 60)
    await sleep(3000)
    assert.equal((await state('own'))!.born, was, 'another page')
    return said().slice(from).join(' | ') || 'nothing said'
  }
  // Elsewhere the app only counts (hangs.rs).
  await phone?.ready()
  if (!kit.linux) return void await check('a page that stands still for forty seconds stays, and the hub hears how long it stood', async () => {
    const was = (await state('own'))!.born
    const stops = 'for (const end = Date.now() + 40000; Date.now() < end;);'
    // The Simulator's hand gives no touch to a page that stands still already: there his press is what stops it. So this does not show
    // that a press on a page which stood still before it is counted on an iPhone.
    if (phone) await on('own', `(addEventListener('pointerdown', () => setTimeout(() => { ${stops} }, 500), { once: true, capture: true }), 1)`)
    else {
      await on('own', `(setTimeout(() => { ${stops} }, 50), 1)`)
      await sleep(500)
    }
    await press()
    await until('how long', () => said().some((reason) => /^answered after [34]\d s/.test(reason)), 70)
    assert.equal((await state('own'))!.born, was, 'another page')
    phone?.done()
    return said().join(' | ')
  })
  // The driver let go of the app as the page's process ended, and is needed for the dialog.
  await kit.stop()
  await kit.open(true)
  await signedIn()
  // One film stands in the page for all that follows: without it nothing here would come into question.
  const opensFilm = async (page: 'own' | 'further') => {
    await on(page, '(window.__parts = [], 1)')
    for (let i = 0; i < film.length; i += 400_000) await on(page, `(window.__parts.push('${film.slice(i, i + 400_000)}'), 1)`)
    await on(page, `(() => {
      const beside = document.createElement('video'), file = new Blob([Uint8Array.from(atob(window.__parts.join('')), (c) => c.charCodeAt(0))], { type: 'video/webm' })
      Object.assign(beside, { muted: true, loop: true, src: URL.createObjectURL(file) })
      beside.style.cssText = 'position:fixed;right:0;bottom:0;width:200px;pointer-events:none'
      document.body.append(beside)
      return beside.play().then(() => 1)
    })()`)
  }
  await check('a film is open in the page', () => opensFilm('own'))
  await check('a page that works hard for forty seconds stays, and the hub hears how long it stood', async () => {
    const told = await stays(true, () => on('own', '(setTimeout(() => { for (const end = Date.now() + 40000; Date.now() < end;); }, 50), 1)'))
    await until('how long', () => said().some((reason) => /^answered after [34]\d s/.test(reason)))
    return told
  })
  await check('so does one that waits for his answer to a dialog', () => stays(true, () => on('own', `(setTimeout(() => alert('x'), 50), 1)`), answersDialog))
  // The app asks 3 seconds after his press, and looks a second later at what it heard.
  await check('and one whose dialog opens right after it has answered the app', () => stays(true, async () => {
    await on('own', `(setTimeout(() => alert('x'), 3500), 1)`)
    await press()
    await sleep(5000)
  }, answersDialog))
  await check('one whose hub is slow', () => stays(false, async () => {
    await box.write('slow')
    holds = true
    await send()
    await until('the message at the hub’s door', () => held.length)
  }, async () => { holds = false; for (const go of held.splice(0)) go() }))
  // As a site in the Workspace is framed (web/src/WorkspaceSite.tsx).
  const site = http.createServer((q, r) => { if (q.url === '/') r.end('<script>const r = new XMLHttpRequest(); r.open("GET", "/never", false); r.send()</script>') }).listen(0, '127.0.0.1')
  await check('one with a site in it that asks its computer and waits', () => stays(false, async () => {
    await on('own', `(() => { const frame = document.createElement('iframe'); frame.allow = "clipboard-write; sync-xhr 'none'"; frame.sandbox = 'allow-scripts allow-same-origin'; frame.src = 'http://127.0.0.1:${(site.address() as AddressInfo).port}/'; document.body.append(frame); return 1 })()`)
  }, async () => { site.closeAllConnections(); site.close() }))
  await check('one held in a debugger', () => {
    const { pages } = processes()
    return stays(true, async () => { for (const pid of pages) process.kill(pid, 'SIGSTOP') }, async () => { for (const pid of pages) process.kill(pid, 'SIGCONT') })
  })
  await check('and one whose computer slept', async () => {
    const was = (await state('own'))!.born, { app, pages } = processes(), from = said().length
    await press()
    for (const pid of [app, ...pages]) process.kill(pid, 'SIGSTOP')
    await sleep(45_000)
    for (const pid of [app, ...pages]) process.kill(pid, 'SIGCONT')
    await until('its answer', lives)
    await sleep(8000)
    assert.equal((await state('own'))!.born, was, 'another page')
    assert.deepEqual(said().slice(from), [])
  })
  // Behind another hub's page he sees none of it, as in a minimised window: nothing is asked then.
  const inFront = (page: 'own' | 'further') => until(`the ${page} page in front`, async () => (await state(page))?.seen === 'visible')
  /** By the page he leaves: another has no say in it. */
  const show = async (page: 'own' | 'further') => {
    await on(page === 'own' ? 'further' : 'own', `window.__TAURI_INTERNALS__.invoke('hub_show', { id: '${page === 'own' ? 'own' : further}' }).then(() => 1)`)
    await inFront(page)
  }
  let further = ''
  await check('a page out of sight is not asked', async () => {
    const was = (await state('own'))!.born, from = said().length
    await on('own', `window.__TAURI_INTERNALS__.invoke('hub_add', ${JSON.stringify({ link: await kit.B.link('of B'), name: 'Bob' })}).then(() => 1)`)
    await until('the further hub signed in', async () => (await state('further'))?.text.includes('work'), 60)
    further = (await kit.list()).find((h) => !h.own)!.id
    await on('own', '(setTimeout(() => { for (const end = Date.now() + 40000; Date.now() < end;); }, 50), 1)')
    for (const end = Date.now() + 45_000; Date.now() < end; await sleep(5000)) await press()
    await until('its answer', lives, 60)
    assert.equal((await state('own'))!.born, was, 'another page')
    assert.deepEqual(said().slice(from), [])
  })
  await check('a dialog still waits for him when he has been away from the page and is back', async () => {
    await show('own')
    return stays(true, async () => {
      await on('own', `(setTimeout(() => alert('x'), 50), 1)`)
      await sleep(1000)
      await press()
      await sleep(5000)
      // His own page cannot show him another now: he opens a link to it.
      await on('link', `vocorum://open/h/${kit.B.short}/x/usage`)
      await inFront('further')
      await sleep(4000)
      await on('further', `window.__TAURI_INTERNALS__.invoke('hub_show', { id: 'own' }).then(() => 1)`)
      await sleep(1000)
      assert.equal((await state('further'))?.seen, 'hidden', 'he is back')
    }, answersDialog)
  })
  // The other page answers once and stands still from then on, in a dialog with a film open: to the app it is as one that a film stopped.
  await check('a page that works hard stays beside another hub’s that stands still', async () => {
    // WebKit begins no film in a page behind another.
    if ((await state('further'))?.seen !== 'visible') await show('further')
    await opensFilm('further')
    await show('own')
    return stays(true, async () => {
      await on('further', `(setTimeout(() => alert('x'), 5500), 1)`)
      await on('own', '(setTimeout(() => { for (const end = Date.now() + 50000; Date.now() < end;); }, 50), 1)')
    })
  })
}

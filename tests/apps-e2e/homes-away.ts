// He presses Send with files and puts the iPhone away (`homes.ts --platform ios --away`): iOS goes on with them by itself
// (away.rs, Away.swift) and the hub sends the message, once. His hub is reached through a line of 2 MB a second here.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import { asPage } from './as-page.ts'
import type { Kit } from './homes.ts'

const SLOW = 2 * 1024 * 1024
let rate = SLOW
/** Until when a line that all connections share is taken. */
let taken: number | null = null
const open = new Set<net.Socket>()
/** What has gone up to the hub, of all files and words. */
let flowed = 0
/** No line at all: what is open breaks, and nothing new is taken. */
let dead = false
/** Every connection stands but carries no more than its beginning: nobody is told that it is broken. */
let stuck = false
/** The same for those that begin from now on: the ones there are go on. */
let newStand = false
const BEGINNING = 20_000
const held = new Set<() => void>()
/** Those that stand since they began, until they go on. */
const standing = new Set<() => void>()
/** Where the line leads instead, for a while. */
let elsewhere = 0

/** Milliseconds to the hub and back, beside what the bytes take. */
let trip = 0
/** Hands on what comes `trip / 2` later, in its order. */
function later(to: net.Socket) {
  const all: { at: number; bytes: Buffer }[] = []
  let waits = false
  const out = () => {
    waits = false
    while (all.length && all[0]!.at <= Date.now()) to.write(all.shift()!.bytes)
    if (all.length) { waits = true; setTimeout(out, Math.max(1, all[0]!.at - Date.now())) }
  }
  return (bytes: Buffer, past = Date.now()) => { all.push({ at: past + trip / 2, bytes }); if (!waits) { waits = true; setTimeout(out, Math.max(1, all[0]!.at - Date.now())) } }
}

/** The port of a slow line to `port`. */
export async function slowed(port: number, here = 0) {
  const server = net.createServer((from) => {
    if (dead) return void from.destroy()
    const to = net.connect(elsewhere || port, '127.0.0.1')
    open.add(from)
    const [up, down] = [later(to), later(from)]
    let stands = newStand
    let had = 0
    from.on('data', (bytes) => {
      // Nothing after its beginning gets through, and nobody is told.
      if (stands && had > BEGINNING) {
        from.pause()
        from.unshift(bytes)
        return void standing.add(() => { stands = false; from.resume() })
      }
      if (trip) {
        flowed += bytes.length
        had += bytes.length
        const now = Date.now()
        taken = Math.max(now, taken ?? 0) + (bytes.length / rate) * 1000
        up(bytes, taken)
        // A timer is late by a millisecond or two: it reads on a little before the line is free.
        if (taken - now > 10) { from.pause(); setTimeout(() => from.resume(), taken - now - 10) }
        return
      }
      from.pause()
      const on = () => {
        held.delete(on)
        flowed += bytes.length
        had += bytes.length
        to.write(bytes)
        const now = Date.now(), ms = (bytes.length / rate) * 1000
        if (taken !== null) taken = Math.max(now, taken) + ms
        setTimeout(() => from.resume(), taken === null ? ms : taken - now)
      }
      if (stuck && had > BEGINNING) held.add(on)
      else on()
    })
    to.on('data', (bytes) => { if (trip) down(bytes); else from.write(bytes) })
    const end = () => { open.delete(from); from.destroy(); to.destroy() }
    for (const s of [from, to]) s.on('error', end).on('close', end)
  })
  await new Promise<void>((resolve) => server.listen(here, '127.0.0.1', resolve))
  server.unref()
  return (server.address() as net.AddressInfo).port
}
const cutLines = () => { for (const s of open) s.destroy() }
export const line = {
  /** Bytes a second: each connection's, or all of them together (`shared`), as on a real line. */
  is(bytes: number, shared = false, far = 0) { rate = bytes; taken = shared ? 0 : null; trip = far },
  newStands(on: boolean) { newStand = on },
  /** Those that stood carry on, with nothing lost, and new ones do not stand. */
  goesOn() { newStand = false; for (const on of standing) on(); standing.clear() },
  /** All that went up over it so far. */
  up: () => flowed,
  cut: cutLines,
  stuck(is: boolean) { stuck = is; if (!is) for (const on of [...held]) on() },
  gone(is: boolean) { dead = is; if (is) cutLines() },
  /** Another computer answers at the hub's address; 0: the hub again. */
  leads(port: number) { elsewhere = port; cutLines() },
}

/** The phone in his hand, and the page's own message box. */
export function his({ A, work, on, until }: Pick<Kit, 'A' | 'work' | 'on' | 'until'>, sh: (script: string) => string) {
  const messages = async (text: string) => (await A.hub.twin.prisma.message.findMany({ where: { channelId: work, content: text } })).map((m) => ({ attachments: JSON.parse(m.attachments) as { id: string; size: number }[] }))
  const leave = () => sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
  const back = () => sh('xcrun simctl launch "$udid" dev.xipz.vocorum >/dev/null')
  // As the system ends an app that stands still: no word to it.
  const kill = () => sh('kill -9 $(xcrun simctl spawn "$udid" launchctl list | awk \'/UIKitApplication:dev.xipz.vocorum/{print $1}\')')

  /** A picture of noise, as large as it looks, as the newest in the library; its hash. */
  const picture = (side: number) => {
    const file = `/tmp/vocorum-away-${process.pid}.png`
    execFileSync('python3', ['-c', `
import os, struct, sys, zlib
w = ${side}
raw = b''.join(b'\\0' + os.urandom(w * 3) for _ in range(w))
part = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
open(sys.argv[1], 'wb').write(b'\\x89PNG\\r\\n\\x1a\\n' + part(b'IHDR', struct.pack('>IIBBBBB', w, w, 8, 2, 0, 0, 0)) + part(b'IDAT', zlib.compress(raw, 0)) + part(b'IEND', b''))
`, file])
    const bytes = fs.readFileSync(file)
    fs.rmSync(file)
    execFileSync('ssh', [process.env['VOCORUM_E2E_MAC'] ?? 'mac', `cat > ${file}`], { input: bytes })
    sh(`xcrun simctl addmedia "$udid" ${file}; rm -f ${file}`)
    return createHash('sha256').update(bytes).digest('hex')
  }
  // No stretch of it is like another: a piece at a wrong place shows.
  const byte = (_: number, i: number) => Math.imul(i ^ (i >>> 13), 2654435761) >>> 24
  const hashOf = (size: number) => createHash('sha256').update(new Uint8Array(size).map(byte)).digest('hex')

  /** What he does himself in the page's own message box: words, a file or a photo of the library, Send, Cancel. */
  const press = (what: string) => `(() => { const all = [...document.querySelectorAll(${JSON.stringify(what)})].filter((el) => el.getClientRects().length && !el.disabled); if (!all.length) return 0; all.at(-1).click(); return 1 })()`
  const box = {
    async write(text: string, chat = work) {
      await on('own', `(location.hash = '#/c/${chat}', 1)`)
      await until('the message box', () => on('own', `(() => {
        const area = document.querySelector('.composer textarea')
        if (!area) return 0
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(text)})
        area.dispatchEvent(new Event('input', { bubbles: true }))
        return area.value === ${JSON.stringify(text)} ? 1 : 0
      })()`))
    },
    // The system's own Files window takes no press of a script: the page's input gets the file as from it.
    async file(name: string, size: number) {
      await on('own', `(setTimeout(() => {
        const input = document.querySelector('.composer > input[type=file]'), given = new DataTransfer()
        given.items.add(new File([new Uint8Array(${size}).map(${byte})], '${name}', { type: 'application/octet-stream' }))
        input.files = given.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }), 1)`)
      await until('the file in the box', () => on('own', `document.querySelectorAll('.upload-row > .upload-thumb').length`))
    },
    /** Send, by its own button; the same in one script with something else. */
    press: press('button[aria-label="Send"]'),
    /** The newest films or photos of the library. */
    async library(kind: 'Photo' | 'Video', count = 1, first = 0) {
      await on('own', `document.querySelector('.attach-sheet:not(.leaving)') ? 1 : ${press('.composer [aria-label="Add to message"]')}`)
      const tiles = `[...document.querySelectorAll('.attach-tile[aria-label^=${kind}]')]`
      await until(`the newest ${kind}s`, () => on('own', `${tiles}.slice(${first}, ${first + count}).filter((tile) => tile.querySelector('img')?.naturalWidth).length === ${count} ? 1 : 0`), 40)
      for (let i = 0; i < count; i++) {
        await on('own', `(${tiles}[${first + i}].click(), 1)`)
        await until('it is picked', () => on('own', `document.querySelectorAll('.attach-tile[aria-pressed=true]').length === ${i + 1} ? 1 : 0`))
      }
    },
    /** Every photo out of it again, by the ticks: what he takes back lies in it as he had it. How many there were. */
    async empty() {
      const ticked = () => on<number>('own', `document.querySelectorAll('.attach-tile[aria-pressed=true]').length`)
      await on('own', `document.querySelector('.attach-sheet:not(.leaving)') ? 1 : ${press('.composer [aria-label="Add to message"]')}`)
      await until('the photos', () => on('own', `document.querySelector('.attach-tile[aria-pressed]') ? 1 : 0`))
      const had = Number(await ticked())
      for (let left = had; left; left--) {
        await on('own', `(document.querySelector('.attach-tile[aria-pressed=true]').click(), 1)`)
        await until('it is out again', async () => Number(await ticked()) === left - 1)
      }
      await until('nothing in the box', () => on('own', `document.querySelectorAll('.upload-row > .upload-thumb').length ? 0 : 1`))
      return had
    },
    /** What is no photo of the library out of it again, by its own button. */
    async out(name: string) {
      await until(`${name} in the box`, () => on('own', press(`.upload-thumb:not(.leaving) > [aria-label="Remove ${name}"]`)))
      await until('nothing in the box', () => on('own', `document.querySelectorAll('.upload-row > .upload-thumb').length ? 0 : 1`))
    },
    /** The sheet lists the library as it opens and as he is back in the app, not while it stands there. */
    async relist(photos: number) {
      await until('the new photos', () => on('own', `document.querySelectorAll('.attach-tile[aria-label^=Photo]').length === ${photos} ? 1 : (window.dispatchEvent(new Event('vocorum:resumed')), 0)`), 40)
    },
    async photo() {
      await on('own', press('.composer [aria-label="Add to message"]'))
      await until('the newest photo', () => on('own', `(() => { const tile = document.querySelector('.attach-tile[aria-label^=Photo]'); if (!tile?.querySelector('img')?.naturalWidth) return 0; tile.click(); return 1 })()`), 40)
      await until('it is picked', () => on('own', `document.querySelectorAll('.attach-tile[aria-pressed=true]').length`))
    },
    /** Cancel, on its row in the chat. */
    cancel: (text: string) => on('own', `(() => {
      const row = [...document.querySelectorAll('.message')].find((el) => el.innerText.includes(${JSON.stringify(text)}))
      const button = [...(row?.querySelectorAll('button') ?? [])].find((el) => (el.getAttribute('aria-label') ?? el.innerText).trim() === 'Cancel')
      if (!button) return 0
      button.click()
      return 1
    })()`),
    send: () => until('Send', () => on('own', press('button[aria-label="Send"]'))),
    /** Its rows in the chat, by how each stands. */
    rows: async (text: string) => (await on<string[]>('own', `[...document.querySelectorAll('.message')].filter((el) => el.innerText.includes(${JSON.stringify(text)})).map((el) => el.matches('.failed') ? 'failed' : el.matches('.uploading, .sending') ? 'on its way' : 'sent')`))!,
    left: (text: string) => until('the message left with the hub', async () => (await A.hub.store.db.execute({ sql: "SELECT 1 FROM waiting_sends WHERE body LIKE ? AND error IS NOT 'taken back'", args: [`%${text}%`] })).rows.length),
  }
  /** What its files hold, as the hub has them: the hub itself looks only at the length. */
  const hashes = (attachments: { id: string }[]) => Promise.all(attachments.map(async ({ id }) => createHash('sha256').update(fs.readFileSync(A.hub.attachments.fileOf((await A.hub.attachments.known(id))!))).digest('hex')))
  return { messages, leave, back, kill, picture, byte, hashOf, box, hashes }
}

export async function away(kit: Kit, sh: (script: string) => string) {
  const { A, work, ownerUserId, on, until, sleep, open: start, signedIn, stop } = kit
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1]!.split('|') : ['']
  const check: Kit['check'] = async (what, does) => { if (only.some((words) => what.includes(words))) await kit.check(what, does) }
  const PAGE = asPage(A.hub, ownerUserId)
  const { messages, leave, back, kill, picture, byte, hashOf, box, hashes: held } = his(kit, sh)

  sh('xcrun simctl privacy "$udid" grant photos dev.xipz.vocorum')
  let expected = picture(2600)
  await start(true); await signedIn()

  /** Sends the picture as the page does: the message is with the hub as soon as the upload has its id. */
  const library = async (text: string, nonce: string) => {
    await on('own', `(async () => {
      const inv = window.__TAURI_INTERNALS__.invoke, [photo] = await inv('photos_recent', { limit: 1 })
      window.__p = { sent: 0 }
      const progress = '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback((m) => { const p = m.message ?? m; if (p && typeof p.sent === 'number') Object.assign(window.__p, p) })
      inv('photos_upload', { id: photo.id, filename: 'noise.png', token: '${nonce}', progress, parts: 'box:${nonce}' }).then((done) => { window.__p.done = done }, (error) => { window.__p.failed = error })
      return 1
    })()`)
    const { upload } = await until('its id', () => on<{ upload?: string; total: number }>('own', `window.__p.upload ? window.__p : null`), 60) as { upload: string }
    const said = await on<number>('own', `fetch('/client/channels/${work}/messages/when-uploaded', { method: 'POST', headers: ${PAGE}, body: JSON.stringify({ content: ${JSON.stringify(text)}, nonce: '${nonce}', enforce_nonce: true, attachmentIds: ['upload:${upload}'] }) }).then((r) => r.status)`)
    assert.equal(said, 202)
    return upload
  }
  /** The message is at the hub, once, and its files are byte for byte `hashes`: the hub itself looks only at the length. */
  // It fails when nothing has gone up for `seconds`, however slow this computer is: a busy one took longer than any fixed time.
  const whole = async (text: string, seconds: number, ...hashes: string[]) => {
    if (!hashes.length) hashes = [expected]
    const began = Date.now(), had = flowed
    let all = await messages(text)
    for (let last = began, seen = flowed; !all.length; all = await messages(text)) {
      await sleep(500)
      if (flowed - seen > 100_000) [seen, last] = [flowed, Date.now()]
      const s = Math.round((Date.now() - began) / 1000)
      if (Date.now() - last > seconds * 1000 || s > 1800) throw new Error(`${text} is not at the hub after ${s} s: ${flowed - had} bytes went up since, none for ${Math.round((Date.now() - last) / 1000)} s`)
    }
    console.log(`      ${text}: there after ${Math.round((Date.now() - began) / 1000)} s, ${Math.round((flowed - had) / 1e6)} MB went up`)
    const [message] = all
    assert.deepEqual(await held(message!.attachments), hashes, `${text} does not have the files he sent`)
    return message!.attachments[0]!.size
  }
  let size = 0


  const byHimself = async () => {
      const film = 40 * 1024 * 1024
    await check('his own message box: a photo of the library, Send, and the phone put away: the same', async () => {
      rate = SLOW
      expected = picture(2600)
      await box.write('BOX PHOTO'); await box.photo(); await box.send(); await box.left('BOX PHOTO')
      await sleep(1500)
      assert.equal((await messages('BOX PHOTO')).length, 0)
      leave()
      await whole('BOX PHOTO', 90).finally(back)
      await until('it stands sent', async () => (await box.rows('BOX PHOTO')).join() === 'sent')
      await sleep(3000)
      assert.equal((await messages('BOX PHOTO')).length, 1)
    })

    await check('his own message box: away, back, and Cancel: words and file are his again and nothing arrives; sent again it comes once, whole', async () => {
      rate = SLOW
      await box.write('BOX CANCEL'); await box.file('again.bin', film); await box.send(); await box.left('BOX CANCEL')
      await sleep(2000); leave(); await sleep(4000); back(); await sleep(1000)
      assert.equal(await box.cancel('BOX CANCEL'), 1)
      await until('his words back in the box', () => on('own', `document.querySelector('.composer textarea').value === 'BOX CANCEL' && document.querySelectorAll('.upload-row > .upload-thumb').length === 1 ? 1 : 0`))
      rate = 20 * SLOW
      await sleep(15_000)
      assert.deepEqual([(await messages('BOX CANCEL')).length, await box.rows('BOX CANCEL')], [0, []])
      await box.send()
      assert.equal(await whole('BOX CANCEL', 60, hashOf(film)), film)
      await sleep(3000)
      assert.equal((await messages('BOX CANCEL')).length, 1)
    })

    await check('his own message box: a file, Send, and the phone put away: the message comes once, whole, and stands sent when he is back', async () => {
      rate = SLOW
      await box.write('BOX FILE'); await box.file('film.bin', film); await box.send(); await box.left('BOX FILE')
      await sleep(3000)
      assert.deepEqual(await box.rows('BOX FILE'), ['on its way'])
      assert.equal((await messages('BOX FILE')).length, 0)
      leave()
      const began = Date.now()
      assert.equal(await whole('BOX FILE', 90, hashOf(film)).finally(back), film)
      const took = Math.round((Date.now() - began) / 1000)
      await until('it stands sent', async () => (await box.rows('BOX FILE')).join() === 'sent')
      await sleep(3000)
      assert.deepEqual(await box.rows('BOX FILE'), ['sent'])
      assert.equal((await messages('BOX FILE')).length, 1)
      return `there ${took} s after he left`
    })
    rate = SLOW
  }

  // --box: only these.
  if (process.argv.includes('--box')) return byHimself()

  await check('left while a photo goes up: it arrives, and the message once, with the app away', async () => {
    await library('AWAY ONE', '9001'); await sleep(1500)
    const had = await on<{ sent: number; total: number }>('own', 'window.__p')
    assert.ok(had!.sent > 0 && had!.sent < had!.total, JSON.stringify(had))
    leave()
    size = await whole('AWAY ONE', 60)
    assert.equal(size, had!.total)
    back()
    const done = await until('the app has its answer', () => on<{ done?: { id: string; size: number }; failed?: unknown }>('own', 'window.__p.done || window.__p.failed ? window.__p : null'), 30)
    assert.equal(done.done?.size, size, JSON.stringify(done))
    assert.equal((await messages('AWAY ONE')).length, 1)
    return `${had!.sent} of ${size} bytes were there when he left`
  })

  await check('back in the middle: the app goes on from there', async () => {
    await library('AWAY TWO', '9002'); await sleep(1500)
    leave(); await sleep(4000); back()
    assert.equal(await whole('AWAY TWO', 60), size)
    await until('the app has its answer', () => on('own', 'window.__p.done ? 1 : null'), 30)
    assert.equal((await messages('AWAY TWO')).length, 1)
  })

  await check('the line is cut while he is away: iOS sends it again and it is whole', async () => {
    await library('AWAY THREE', '9003'); await sleep(1500)
    leave(); await sleep(4000); cutLines()
    assert.equal(await whole('AWAY THREE', 90), size)
    back(); await sleep(2000)
    assert.equal((await messages('AWAY THREE')).length, 1)
  })

  await check('iOS ends the app while he is away: it arrives all the same', async () => {
    await library('AWAY FOUR', '9004'); await sleep(1500)
    leave(); await sleep(3000); kill()
    assert.equal(await whole('AWAY FOUR', 60), size)
    await stop(); await start(true); await signedIn()
    assert.equal((await messages('AWAY FOUR')).length, 1)
  })

  /** A file the page sends itself: its first piece is with the hub, the rest put aside in the app, the message left with the hub. */
  const bytes = 16 * 1024 * 1024
  const begin = (nonce: string, size: number) => `fetch('/client/uploads/parts?key=page-file-${nonce}&size=${size}', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': 'page.bin', 'x-size': '${size}', 'x-upload-key': 'page-file-${nonce}' } }).then((r) => r.json())`
  const putAside = (text: string, nonce: string, size: number, slowly = false) => on('own', `(delete window.__k, window.__at = 0, (async () => {
      const inv = window.__TAURI_INTERNALS__.invoke, file = new Uint8Array(${size}).map(${byte})
      const { id } = await ${begin(nonce, size)}
      const first = await fetch('/client/uploads/parts/' + id + '?at=0', { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: file.slice(0, 1 << 20) })
      const said = await fetch('/client/channels/${work}/messages/when-uploaded', { method: 'POST', headers: ${PAGE}, body: JSON.stringify({ content: ${JSON.stringify(text)}, nonce: '${nonce}', enforce_nonce: true, attachmentIds: ['upload:' + id] }) })
      if (said.status !== 202) throw new Error('the message was refused: ' + said.status)
      for (let at = 1 << 20; at < file.length; at += 1 << 20) {
        await inv('away_keep', file.slice(at, at + (1 << 20)), { headers: { 'x-upload': id, 'x-from': '1048576', 'x-at': String(at), 'x-size': '${size}' } })
        window.__at = Math.min(at + (1 << 20), file.length)
        // Slowly while he looks, or the last piece is there before he can leave.
        if (${slowly} && !document.hidden) await new Promise((r) => setTimeout(r, 50))
      }
      window.__k = [id, first.status, said.status]
      return 1
    })().catch((e) => { window.__k = [String(e)] }), 1)`)
  /** How much is put aside, once some is. A message that was refused never comes, however well its files go up. */
  const pieces = async () => {
    const [at, failed] = await until('some pieces', async () => { const now = await on<[number, string | null]>('own', `[window.__at, String(window.__k).includes('Error') ? String(window.__k) : null]`); return now && (now[0] || now[1]) ? now : null }, 60)
    if (failed) throw new Error(failed)
    return at
  }
  const own = async (text: string, nonce: string, size = bytes) => {
    await putAside(text, nonce, size)
    const [id, ...said] = await until('put aside', () => on<unknown[]>('own', 'window.__k ?? null'), 60)
    assert.deepEqual(said, [200, 202], String(id))
    return id as string
  }

  await check('a file of the page itself, put aside in the app: it goes on too', async () => {
    await own('AWAY FIVE', '9005')
    leave()
    assert.equal(await whole('AWAY FIVE', 60, hashOf(bytes)), bytes)
    back(); await sleep(1500)
    assert.equal((await messages('AWAY FIVE')).length, 1)
  })

  await check('left while the page is still putting a file aside: it goes on all the same', async () => {
    const size = 200 * 1024 * 1024
    await putAside('AWAY NINE', '9009', size, true)
    const at = await pieces()
    leave()
    rate = 20 * SLOW
    try {
      assert.equal(await whole('AWAY NINE', 180, hashOf(size)), size)
    } finally {
      rate = SLOW; back()
    }
    await sleep(1500)
    assert.equal((await messages('AWAY NINE')).length, 1)
    return `${at} of ${size} bytes were put aside when he left`
  })

  /** Files of one message, as the page does it: all begun, the message with the hub, then put aside one after the other. */
  const several = (text: string, nonce: string, sizes: number[], begins = '') => on('own', `(delete window.__k, window.__at = 0, (async () => {
      const inv = window.__TAURI_INTERNALS__.invoke, sizes = ${JSON.stringify(sizes)}, ids = []
      for (const [i, size] of sizes.entries()) {
        const key = 'page-file-${nonce}-' + i
        ids.push((await fetch('/client/uploads/parts?key=' + key + '&size=' + size, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': 'page.bin', 'x-size': String(size), 'x-upload-key': key } }).then((r) => r.json())).id)
      }
      const said = await fetch('/client/channels/${work}/messages/when-uploaded', { method: 'POST', headers: ${PAGE}, body: JSON.stringify({ content: ${JSON.stringify(text)}, nonce: '${nonce}', enforce_nonce: true, attachmentIds: ids.map((id) => 'upload:' + id) }) })
      if (said.status !== 202) throw new Error('the message was refused: ' + said.status)
      window.__k = said.status
      ${begins}
      for (const [i, size] of sizes.entries()) {
        const file = new Uint8Array(size).map(${byte})
        for (let at = 0; at < size; at += 1 << 20) {
          await inv('away_keep', file.slice(at, at + (1 << 20)), { headers: { 'x-upload': ids[i], 'x-from': '0', 'x-at': String(at), 'x-size': String(size) } })
          window.__at += Math.min(1 << 20, size - at)
          if (!document.hidden) await new Promise((r) => setTimeout(r, 50))
        }
      }
    })().catch((e) => { window.__k = String(e) }), 1)`)

  await check('two files in one message, left in the middle of the first: both go on', async () => {
    const sizes = [60 * 1024 * 1024, 40 * 1024 * 1024]
    await several('AWAY TEN', '9010', sizes)
    const at = await pieces()
    leave()
    rate = 20 * SLOW
    try {
      assert.equal(await whole('AWAY TEN', 180, ...sizes.map(hashOf)), sizes[0])
    } finally {
      rate = SLOW; back()
    }
    await sleep(1500)
    assert.equal((await messages('AWAY TEN')).length, 1)
    assert.ok(at! < sizes[0]!, 'the first was whole before he left')
    return `${at} of ${sizes[0]} bytes of the first were put aside when he left`
  })

  await check('left right after Send, before the first piece: it goes on', async () => {
    // The first piece comes a second after the page is out of sight.
    await several('AWAY ELEVEN', '9011', [bytes], `while (!document.hidden) await new Promise((r) => setTimeout(r, 20)); window.__left = window.__at; await new Promise((r) => setTimeout(r, 1000))`)
    assert.equal(await until('the message left with the hub', () => on('own', 'window.__k ?? null'), 60), 202)
    leave()
    try {
      assert.equal(await whole('AWAY ELEVEN', 60, hashOf(bytes)), bytes)
    } finally { back() }
    await sleep(1500)
    assert.equal((await messages('AWAY ELEVEN')).length, 1)
    assert.equal(await on('own', 'window.__left'), 0)
  })

  await check('taken back after a new start of the app, while iOS sends: it stops, and nothing arrives', async () => {
    const size = 10 * bytes, upload = await own('AWAY SIX', '9006', size)
    rate = SLOW
    const left = Date.now(), had = flowed
    leave()
    // iOS begins half a minute after he left. Nobody else sends this file.
    await until('iOS sends', () => flowed - had > 4 * SLOW, 90)
    const began = Math.round((Date.now() - left) / 1000)
    kill()
    await start(true); await signedIn()
    const was = flowed; await sleep(2000)
    const sending = flowed - was
    assert.ok(sending > 1_000_000, `iOS did not send any more as he took it back: ${sending} bytes in 2 s`)
    const went = await on<string>('own', `window.__TAURI_INTERNALS__.invoke('away_let_go', { upload: '${upload}' }).then(() => 'gone', String)`)
    // What was on the line already, between the phone and here, still comes: until two seconds bring nothing.
    const taken = Date.now(), first = flowed
    for (let last = -1; flowed - last > 50_000 && Date.now() - taken < 20_000;) { last = flowed; await sleep(2000) }
    const drained = `${flowed - first} on the line until ${Math.round((Date.now() - taken) / 1000)} s after`
    const then = flowed; await sleep(8000)
    const more = flowed - then
    // Only now: a request about the upload ends the part that is on its way.
    const said = await on<{ before: number; after: number; hub: number }>('own', `(async () => {
      const before = (await ${begin('9006', size)}).have
      await new Promise((r) => setTimeout(r, 4000))
      return { before, after: (await ${begin('9006', size)}).have, hub: (await fetch('/client/channels/${work}/messages/when-uploaded/9006', { method: 'DELETE' })).status }
    })()`)
    const all = `iOS began after ${began} s, sent ${sending} bytes in the 2 s before he took it back, ${drained}, ${more} in the 8 s behind that: ${JSON.stringify({ went, ...said })}`
    assert.ok(went === 'gone' && more < 200_000 && said!.before > 4 * SLOW && said!.before === said!.after && said!.after < size, all)
    // He puts it away again: iOS has nothing left to begin.
    const last = flowed
    leave(); await sleep(40_000); back(); await sleep(2000)
    assert.ok(flowed - last < 200_000, `${flowed - last} bytes went up after he left again; ${all}`)
    assert.equal((await messages('AWAY SIX')).length, 0)
    return `${all}; ${flowed - last} after he left again`
  })

  await check('iOS ends the app while it sends, he opens it, it goes on, he leaves again: byte for byte his file', async () => {
    expected = picture(6000)
    await library('AWAY SEVEN', '9007'); await sleep(1500)
    leave(); await sleep(3000); kill()
    await start(true); await signedIn()
    await library('AWAY SEVEN', '9007'); await sleep(2500)
    const had = await on<{ sent: number; total: number }>('own', 'window.__p')
    assert.ok(had!.sent < had!.total, JSON.stringify(had))
    leave(); await sleep(3000)
    rate = 20 * SLOW
    await whole('AWAY SEVEN', 120)
    back(); await sleep(3000)
    assert.equal((await messages('AWAY SEVEN')).length, 1)
    return `${had!.sent} of ${had!.total} bytes were there when he left again`
  })

  await check('left, back and left within two seconds, with a file of some hundred MB', async () => {
    rate = SLOW
    expected = picture(9000)
    await library('AWAY EIGHT', '9008'); await sleep(1000)
    const began = Date.now()
    leave(); back(); leave()
    const took = Date.now() - began
    await sleep(3000)
    rate = 20 * SLOW
    const size = await whole('AWAY EIGHT', 180)
    back(); await sleep(3000)
    assert.equal((await messages('AWAY EIGHT')).length, 1)
    return `${size} bytes, left twice within ${took} ms`
  })

  await byHimself()

  await check('nothing of them is left in the app', async () => {
    assert.equal(sh('find config/away -name "*.rest" 2>/dev/null | wc -l').trim(), '0')
  })
}

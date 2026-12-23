// He presses Send with files and puts the iPhone away (`homes.ts --platform ios --away`): iOS goes on with them by itself
// (away.rs, Away.swift) and the hub sends the message, once. His hub is reached through a line of 2 MB a second here.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import type { Kit } from './homes.ts'

const SLOW = 2 * 1024 * 1024
let rate = SLOW
const open = new Set<net.Socket>()
/** The port of a slow line to `port`. */
export async function slowed(port: number) {
  const server = net.createServer((from) => {
    const to = net.connect(port, '127.0.0.1')
    open.add(from)
    from.on('data', (bytes) => {
      to.write(bytes)
      from.pause()
      setTimeout(() => from.resume(), (bytes.length / rate) * 1000)
    })
    to.pipe(from)
    const end = () => { open.delete(from); from.destroy(); to.destroy() }
    for (const s of [from, to]) s.on('error', end).on('close', end)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  return (server.address() as net.AddressInfo).port
}
const cutLines = () => { for (const s of open) s.destroy() }

export async function away({ A, work, on, until, sleep, check, open: start, signedIn, stop }: Kit, sh: (script: string) => string) {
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
    const said = await on<number>('own', `fetch('/client/channels/${work}/messages/when-uploaded', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: ${JSON.stringify(text)}, nonce: '${nonce}', enforce_nonce: true, attachmentIds: ['upload:${upload}'] }) }).then((r) => r.status)`)
    assert.equal(said, 202)
    return upload
  }
  /** The message is at the hub, once, and its files are byte for byte `hashes`: the hub itself looks only at the length. */
  const whole = async (text: string, seconds: number, ...hashes: string[]) => {
    if (!hashes.length) hashes = [expected]
    const [message] = await until('the message at the hub', async () => { const all = await messages(text); return all.length ? all : null }, seconds)
    const there = await Promise.all(message!.attachments.map(async ({ id }) => createHash('sha256').update(fs.readFileSync(A.hub.attachments.fileOf((await A.hub.attachments.known(id))!))).digest('hex')))
    assert.deepEqual(there, hashes, `${text} does not have the files he sent`)
    return message!.attachments[0]!.size
  }
  let size = 0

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
  // No stretch of it is like another: a piece at a wrong place shows.
  const byte = (_: number, i: number) => Math.imul(i ^ (i >>> 13), 2654435761) >>> 24
  const hashOf = (size: number) => createHash('sha256').update(new Uint8Array(size).map(byte)).digest('hex')
  const begin = (nonce: string, size: number) => `fetch('/client/uploads/parts?key=page-file-${nonce}&size=${size}', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': 'page.bin', 'x-size': '${size}', 'x-upload-key': 'page-file-${nonce}' } }).then((r) => r.json())`
  const putAside = (text: string, nonce: string, size: number, slowly = false) => on('own', `(delete window.__k, window.__at = 0, (async () => {
      const inv = window.__TAURI_INTERNALS__.invoke, file = new Uint8Array(${size}).map(${byte})
      const { id } = await ${begin(nonce, size)}
      const first = await fetch('/client/uploads/parts/' + id + '?at=0', { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: file.slice(0, 1 << 20) })
      const said = await fetch('/client/channels/${work}/messages/when-uploaded', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: ${JSON.stringify(text)}, nonce: '${nonce}', enforce_nonce: true, attachmentIds: ['upload:' + id] }) })
      for (let at = 1 << 20; at < file.length; at += 1 << 20) {
        await inv('away_keep', file.slice(at, at + (1 << 20)), { headers: { 'x-upload': id, 'x-from': '1048576', 'x-at': String(at), 'x-size': '${size}' } })
        window.__at = Math.min(at + (1 << 20), file.length)
        // Slowly while he looks, or the last piece is there before he can leave.
        if (${slowly} && !document.hidden) await new Promise((r) => setTimeout(r, 50))
      }
      window.__k = [id, first.status, said.status]
      return 1
    })().catch((e) => { window.__k = [String(e)] }), 1)`)
  const own = async (text: string, nonce: string, size = bytes) => {
    await putAside(text, nonce, size)
    assert.deepEqual((await until('put aside', () => on<unknown[]>('own', 'window.__k ?? null'), 60)).slice(1), [200, 202])
    return (await on<string[]>('own', 'window.__k'))![0]!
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
    const at = await until('some pieces', () => on<number>('own', 'window.__at || null'), 60)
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
      const said = await fetch('/client/channels/${work}/messages/when-uploaded', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: ${JSON.stringify(text)}, nonce: '${nonce}', enforce_nonce: true, attachmentIds: ids.map((id) => 'upload:' + id) }) })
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
    const at = await until('some pieces', () => on<number>('own', 'window.__at || null'), 60)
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

  await check('taken back after a new start of the app: iOS stops, and nothing arrives', async () => {
    const size = 5 * bytes, upload = await own('AWAY SIX', '9006', size)
    leave(); await sleep(2500); kill()
    await start(true); await signedIn()
    const said = await on<{ went: string; before: number; after: number; hub: number }>('own', `(async () => {
      const went = await window.__TAURI_INTERNALS__.invoke('away_let_go', { upload: '${upload}' }).then(() => 'gone', String)
      const before = (await ${begin('9006', size)}).have
      await new Promise((r) => setTimeout(r, 4000))
      return { went, before, after: (await ${begin('9006', size)}).have, hub: (await fetch('/client/channels/${work}/messages/when-uploaded/9006', { method: 'DELETE' })).status }
    })()`)
    assert.ok(said!.went === 'gone' && said!.before > 1 << 20 && said!.before === said!.after && said!.after < size, JSON.stringify(said))
    assert.equal((await messages('AWAY SIX')).length, 0)
    return JSON.stringify(said)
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

  await check('nothing of them is left in the app', async () => {
    assert.equal(sh('find config/away -name "*.rest" 2>/dev/null | wc -l').trim(), '0')
  })
}

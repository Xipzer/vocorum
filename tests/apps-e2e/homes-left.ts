// He presses Send and puts the iPhone away within a second (`homes.ts --platform ios --left`): words, a voice note, two
// pictures, a film of 200 MB, once with another app in front and once with the phone locked. All of it is at the hub once
// and in his order, also when the line was gone or the app was ended meanwhile, and words within ten seconds.
//
// What a Simulator cannot show: how long the iOS of a real phone lets a request stand that it was given, on mobile data and on
// the battery; a real change from Wi-Fi to mobile data (here every connection breaks and none is taken for a while); and what
// is on the disk of a phone locked with a code (there is none here).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import { his, line } from './homes-away.ts'
import { IOS_SAID } from './ios.ts'
import type { Kit } from './homes.ts'

const mac = process.env['VOCORUM_E2E_MAC'] ?? 'mac', HAND = '/tmp/vocorum-ios-hand'
/** 1 Mbit/s, a phone's line on a bad day; and one for a film. */
const WEAK = 125_000, GOOD = 4_000_000
type Way = 'another app in front' | 'the phone locked'
const WAYS: Way[] = ['another app in front', 'the phone locked']

export async function left(kit: Kit, sh: (script: string) => string) {
  const { A, work, on, until, sleep, check, open: start, signedIn, stop } = kit
  const { messages, back: front, kill, picture, box, hashes, hashOf } = his(kit, sh)
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1]!.split('|') : ['']

  // The phone's side button (ios-hand).
  execFileSync('ssh', [mac, `rm -rf ${HAND}; mkdir -p ${HAND}/asks; tar -xf - -C ${HAND}`], { input: execFileSync('tar', ['-cf', '-', '-C', path.join(import.meta.dirname, 'ios-hand'), '.']) })
  sh(`export PATH=/opt/homebrew/bin:$PATH; cd ${HAND}; xcodegen generate -q </dev/null
    /usr/bin/lockf -k "$HOME/vocorum-staging.noindex/heavy.lock" xcodebuild build-for-testing -project Hand.xcodeproj -scheme Hand -destination 'generic/platform=iOS Simulator' -derivedDataPath dd CODE_SIGNING_ALLOWED=NO </dev/null >build.log 2>&1 || { grep error: build.log | head -5 >&2; exit 1; }
    TEST_RUNNER_HAND=${HAND}/asks xcodebuild test-without-building -project Hand.xcodeproj -scheme Hand -destination "id=$udid" -derivedDataPath dd </dev/null >test.log 2>&1 &`)
  await until('the hand', () => sh(`ls ${HAND}/asks`).includes('ready'), 180)
  const locked = () => sh('xcrun simctl spawn "$udid" notifyutil -g com.apple.springboard.lockstate').endsWith(' 1')

  // Made on the Mac, for the line there may be slow. A film is what it is up to its last box; the rest is a box a player
  // passes over. The newest is the small one.
  const [FILM, SMALL] = [{ at: 1, hash: '' }, { at: 0, hash: '' }]
  sh('xcrun simctl privacy "$udid" grant photos dev.xipz.vocorum')
  for (const [film, size] of [[FILM, 200_000_000], [SMALL, 26_000_000]] as const) film.hash = sh(`f=${HAND}/film.mp4
    /opt/homebrew/bin/ffmpeg -v error -y -f lavfi -i testsrc=size=1280x720:rate=30:duration=4 -pix_fmt yuv420p "$f" </dev/null
    /usr/bin/python3 -c 'import os, struct, sys; f = open(sys.argv[1], "ab"); n = ${size} - f.tell(); f.write(struct.pack(">I", n) + b"free" + os.urandom(n - 8))' "$f"
    xcrun simctl addmedia "$udid" "$f" >/dev/null; shasum -a 256 "$f" | cut -d' ' -f1; rm "$f"; sleep 1`)
  // As large as a phone's own photos, and older than the two small ones.
  const large = [picture(1420), picture(1420), picture(1420)]
  const pictured = [picture(640), picture(640)]
  const sound = `/tmp/vocorum-left-${process.pid}.m4a`
  const ffmpeg = process.env['FFMPEG'] ?? 'ffmpeg'
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=duration=20:amplitude=0.2', '-b:a', '128k', sound])
  const note = fs.readFileSync(sound); fs.rmSync(sound)

  /** What the app said since the case began, each with its time, which is the Mac's. */
  let began = 0, from = ''
  const zone = sh('date +%z')
  const words = (of: string) => sh(`${IOS_SAID(`--start '${from}'`)} | grep -a "${of}" || true`).split('\n').flatMap((l) => {
    const [, time, text] = /^(\S+ \S+) .*?\[vocorum\] (.*)$/.exec(l) ?? []
    return time && Date.parse(`${time} ${zone}`) >= began ? [{ time: Date.parse(`${time} ${zone}`), text: text! }] : []
  })
  const said = () => words('away:').map((l) => l.text)
  const all: string[] = []
  let presses = 900_000, at = 0, before = 0
  /** What went up since Send, and when. */
  let ups: { at: number; bytes: number }[] = []
  const carried = () => {
    const all = ups.at(-1)!.bytes, when = (share: number) => (ups.find(({ bytes }) => bytes >= all * share)!.at / 1000).toFixed(1)
    return `the line took ${Math.round(all / 1000)} kB: a tenth by ${when(0.1)} s, half by ${when(0.5)} s, all by ${when(1)} s`
  }
  /** He presses Send and puts the phone away at once: a script on the Mac waits for the press, so that no way there counts. */
  const sendAndLeave = async (way: Way, press: string) => {
    const n = ++presses
    sh(`(for i in $(seq 1500); do [ -f "$data/tmp/door/answer-${n}.json" ] && break; sleep 0.02; done; ${way === 'the phone locked' ? `touch ${HAND}/asks/press` : `touch ${HAND}/asks/home`}; ${way === 'the phone locked' ? '' : 'sleep 2; xcrun simctl launch "$udid" com.apple.Preferences;'} sleep 2; touch ${HAND}/away-${n}) >/dev/null 2>&1 &`)
    await until('Send', () => on('own', `(() => { if (!(${press})) return 0; localStorage.setItem('pressed', String(Date.now())); fetch('/app/e2e/answer/${n}', { method: 'POST', body: '{}' }); return 1 })()`))
    at = Date.now(); ups = []; before = line.up()
  }
  const back = async (way: Way) => {
    await until('he is away', () => sh(`ls ${HAND}`).includes(`away-${presses}`))
    if (way === 'the phone locked') { assert.ok(locked(), 'the phone was not locked'); sh(`touch ${HAND}/asks/press`); await sleep(1500) }
    front()
    await until('the page', () => on('own', '1'), 30)
  }
  /** How soon after the press he was on his way out: the app's own word. */
  const leftAfter = async () => {
    const pressed = Number(await on<string>('own', `localStorage.getItem('pressed')`))
    const moment = words('he leaves').find((l) => l.time > pressed)?.time
    if (!moment) return 'left at a moment this app does not tell'
    const ms = moment - pressed
    assert.ok(ms < 1000, `he left ${ms} ms after Send`)
    return `left after ${ms} ms`
  }
  /** Seconds after Send until `is`. */
  const within = async (what: string, seconds: number, is: () => Promise<unknown>) => {
    for (;;) {
      ups.push({ at: Date.now() - at, bytes: line.up() - before })
      if (await is()) return Math.round((Date.now() - at) / 100) / 10
      if (Date.now() - at > seconds * 1000) throw new Error(`${what}: not within ${seconds} s after Send. ${said().join(' | ')}`)
      await sleep(100)
    }
  }
  const inChat = async (text: string) => (await messages(text)).length > 0
  const atHub = async (text: string) => await inChat(text) || (await A.hub.store.db.execute({ sql: 'SELECT 1 FROM waiting_sends WHERE body LIKE ? AND error IS NULL', args: [`%${text}%`] })).rows.length > 0
  /** Back in the app nothing comes a second time, and all of it stands in the chat once, in this order. */
  const once = async (...texts: string[]) => {
    await sleep(4000)
    const all = (await A.hub.twin.prisma.message.findMany({ where: { channelId: work, content: { in: texts } } })).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    assert.deepEqual(all.map((m) => m.content), texts)
    for (const text of texts) await until(`${text} stands sent`, async () => (await box.rows(text)).join() === 'sent')
  }
  const test = (what: string, does: () => Promise<unknown>) => (only.some((one) => what.includes(one)) ? check(what, () => { from = sh("date '+%Y-%m-%d %H:%M:%S'"); began = Date.parse(`${from} ${zone}`); return does() }).then(() => { const lines = said(); all.push(...lines); console.log(lines.map((l) => `        ${l}\n`).join('')) }) : Promise.resolve())
  const files = async (text: string) => hashes((await messages(text))[0]!.attachments)

  /** A recording of his that waits in the box: the Simulator has no microphone (sim-install.sh). Its button sends it. */
  const RETRY = `(() => { const button = [...document.querySelectorAll('.voice-recovery button')].find((el) => /^(Retry|Send)/.test((el.getAttribute('aria-label') ?? el.innerText).trim())); if (!button) return 0; button.click(); return 1 })()`
  const record = async (words: string) => {
    await on('own', `(location.hash = '#/', 1)`)
    await on('own', `(async () => {
      const state = await (await fetch('/client/state')).json()
      const db = await new Promise((done) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => done(r.result) })
      const bytes = Uint8Array.from(atob('${note.toString('base64')}'), (c) => c.charCodeAt(0)), nonce = String(BigInt(Date.now() - 1420070400000) << 22n)
      await new Promise((done, fail) => {
        const tx = db.transaction('drafts', 'readwrite')
        tx.objectStore('drafts').put({ key: state.bot.id + '.' + state.input_guild_id + ':' + state.me.id + ':${work}', nonce, words: ${JSON.stringify(words)}, name: 'voice-message.m4a', blob: new Blob([bytes], { type: 'audio/mp4' }), reason: 'The microphone stopped.', meta: { durationSecs: 20, waveform: '' } })
        tx.oncomplete = done; tx.onabort = () => fail(tx.error)
      })
      db.close()
      location.hash = '#/c/${work}'
      return 1
    })()`)
    // The page looks for one as it begins.
    await on('own', '(setTimeout(() => location.reload(), 100), 1)'); await sleep(2000); await signedIn()
    await until('the recording in the box', () => on('own', `document.querySelectorAll('.voice-recovery button').length`))
  }

  await stop(); await start(true); await signedIn()

  for (const way of WAYS) {
    line.is(WEAK)
    await test(`words, ${way}`, async () => {
      const text = `WORDS ${way}`
      await box.write(text); await sendAndLeave(way, box.press)
      const took = await within(text, 10, () => inChat(text)).finally(() => back(way))
      const gone = await leftAfter(); await once(text)
      return `${gone}, in the chat after ${took} s`
    })

    await test(`words with the line gone as he sends, back after 3 s, ${way}`, async () => {
      const text = `LIFT ${way}`
      await box.write(text); line.gone(true)
      await sendAndLeave(way, box.press)
      setTimeout(() => line.gone(false), 3000)
      const took = await within(text, 10, () => inChat(text)).finally(() => back(way))
      const gone = await leftAfter(); await once(text)
      return `${gone}, in the chat after ${took} s`
    })

    await test(`a voice note, ${way}`, async () => {
      const text = `NOTE ${way}`
      await record(text); await sendAndLeave(way, RETRY)
      const took = await within(text, 10, () => inChat(text)).finally(() => back(way))
      const gone = await leftAfter(); await once(text)
      // The hub makes its own kind of file of it: all twenty seconds are there.
      const kept = A.hub.attachments.fileOf((await A.hub.attachments.known((await messages(text))[0]!.attachments[0]!.id))!)
      const seconds = Number(execFileSync(ffmpeg.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', kept], { encoding: 'utf8' }))
      assert.ok(Math.abs(seconds - 20) < 0.2, `it is ${seconds} s long`)
      return `${gone}, in the chat after ${took} s; ${carried()}`
    })

    await test(`two pictures of the library, ${way}`, async () => {
      const text = `PICTURES ${way}`
      await box.write(text); await box.library('Photo', 2); await sendAndLeave(way, box.press)
      const told = await within(`${text} told`, 10, () => atHub(text)), took = await within(text, 90, () => inChat(text)).finally(() => back(way))
      const gone = await leftAfter(); await once(text)
      assert.deepEqual((await files(text)).sort(), [...pictured].sort())
      const made = said().filter((l) => l.includes('made'))
      assert.ok(made.some((l) => l.includes('made in front')), made.join(' | '))
      return `${gone}, the hub told after ${told} s, in the chat after ${took} s; ${carried()}`
    })

    // Two at a time use the line, and the third is iOS's all the same. Under iOS the line breaks once.
    await test(`three photos of 6 MB, and the line breaks after 45 s, ${way}`, async () => {
      line.is(250_000)
      const text = `THREE ${way}`
      await box.write(text); await box.library('Photo', 3, 2); await sendAndLeave(way, box.press)
      setTimeout(() => { line.gone(true); setTimeout(() => line.gone(false), 3000) }, 45_000)
      // All three have their place at the hub while the app still runs.
      const begun = await within('the three begun', 20, async () => {
        const [row] = (await A.hub.store.db.execute({ sql: 'SELECT body, device_id FROM waiting_sends WHERE body LIKE ?', args: [`%${text}%`] })).rows as unknown as { body: string; device_id: string }[]
        const names = row ? (JSON.parse(row.body) as { attachmentIds: string[] }).attachmentIds : []
        const ids = await Promise.all(names.map((name) => (name.startsWith('named:') ? A.hub.attachments.parts.byName(row!.device_id, name.slice('named:'.length)) : name)))
        return ids.length === 3 && ids.every(Boolean)
      }).catch((e: unknown) => { back(way); throw e })
      const took = await within(text, 400, () => inChat(text)).finally(() => back(way))
      const gone = await leftAfter(), lines = said(); await once(text)
      assert.deepEqual((await files(text)).sort(), [...large].sort())
      for (const n of [1, 2, 3]) assert.ok(lines.some((l) => l.includes(`file ${n} of 3; made in front`)), `iOS never had file ${n} from in front: ${lines.join(' | ')}`)
      return `${gone}, all three begun after ${begun} s, in the chat after ${took} s; ${carried()}`
    })

    // The app sends it for as long as iOS lets it, and iOS the rest; the second time the line breaks while iOS has it.
    const breaks = way === 'the phone locked'
    await test(`a film of 200 MB${breaks ? ', and the line breaks after 40 s' : ''}, ${way}`, async () => {
      line.is(GOOD)
      const text = `FILM ${way}`
      await box.write(text); await box.library('Video', 1, FILM.at); await sendAndLeave(way, box.press)
      const told = await within(`${text} told`, 10, () => atHub(text))
      if (breaks) setTimeout(() => { line.gone(true); setTimeout(() => line.gone(false), 3000) }, 40_000)
      const took = await within(text, 1200, () => inChat(text)).finally(() => back(way))
      const gone = await leftAfter(), lines = said()
      await once(text)
      assert.deepEqual(await files(text), [FILM.hash])
      // The first that is told of was made as he left. Where the line broke under it, a later one brought the film.
      const made = lines.filter((l) => l.includes('made')), ios = made.find((l) => l.includes('status 200'))
      assert.match(made[0] ?? '', /made in front/)
      assert.ok(ios, `iOS did not bring it: ${lines.join(' | ')}`)
      return `${gone}, the hub told after ${told} s, in the chat after ${took} s; ${ios}`
    })

    await test(`a film, and words behind it, ${way}`, async () => {
      line.is(GOOD)
      const [first, second] = [`FILM FIRST ${way}`, `WORDS SECOND ${way}`]
      await box.write(first); await box.library('Video'); await box.send()
      await box.write(second); await sendAndLeave(way, box.press)
      const told = await within(`${second} told`, 10, () => atHub(second))
      const took = await within(second, 400, () => inChat(second)).finally(() => back(way))
      const gone = await leftAfter(); await once(first, second)
      assert.deepEqual(await files(first), [SMALL.hash])
      return `${gone}, the words at the hub after ${told} s, both in the chat after ${took} s`
    })

    // While the app itself still sends, and once it sleeps and iOS does. In the first case the line breaks too, some seconds
    // after iOS has started the app again from behind, and none is to be had for a moment.
    const ended = way === 'the phone locked' ? 40 : 5
    await test(`words, a film and words again, and iOS ends the app after ${ended} s${ended === 5 ? ', and the line breaks after that' : ''}, ${way}`, async () => {
      line.is(400_000)
      const texts = [`ENDED ONE ${way}`, `ENDED FILM ${way}`, `ENDED TWO ${way}`]
      await box.write(texts[0]!); await box.send()
      await box.write(texts[1]!); await box.library('Video'); await box.send()
      await box.write(texts[2]!); await sendAndLeave(way, box.press)
      await sleep(ended * 1000); assert.equal(await inChat(texts[2]!), false); kill()
      if (ended === 5) setTimeout(() => { line.gone(true); setTimeout(() => line.gone(false), 5000) }, 9000)
      const took = await within(texts[2]!, 600, () => inChat(texts[2]!)).finally(async () => {
        if (way === 'the phone locked') { sh(`touch ${HAND}/asks/press`); await sleep(1500) }
        await stop(); await start(true); await signedIn()
        await on('own', `(location.hash = '#/c/${work}', 1)`)
      })
      await once(...texts)
      assert.deepEqual(await files(texts[1]!), [SMALL.hash])
      return `all in the chat after ${took} s`
    })

    await test(`words and a small file with no line until the app sleeps, ${way}`, async () => {
      const [first, second] = [`TUNNEL ONE ${way}`, `TUNNEL TWO ${way}`]
      line.is(GOOD)
      await box.write(first); line.gone(true); await box.send()
      await box.write(second); await box.file('plan.bin', 300_000); await sleep(1000); await sendAndLeave(way, box.press)
      const again = 45
      setTimeout(() => line.gone(false), again * 1000)
      const took = await within(second, 240, () => inChat(second)).finally(() => { line.gone(false); return back(way) })
      const gone = await leftAfter(), lines = said()
      await once(first, second)
      return `${gone}, in the chat ${Math.round(took - again)} s after the line was back; ${lines.filter((l) => l.includes('status 200')).join(' | ')}`
    })
  }

  await test('the page reaches nobody, he looks at Control Centre, and takes his message back: nothing arrives', async () => {
    const text = 'TAKEN BACK', leavings = () => words('he leaves').length
    line.is(GOOD)
    // The app and iOS have a line, only the page has none: what arrives now they sent.
    await on('own', `(window.__fetch ??= window.fetch, window.fetch = (to, how) => /\\/client\\/(uploads|channels|messages)/.test(String(to.url ?? to)) && (how?.method ?? to.method ?? 'GET') !== 'GET' ? Promise.reject(new TypeError('Load failed')) : window.__fetch(to, how), 1)`)
    await box.write(text); await box.file('plan.bin', 300_000); await sleep(1000); await box.send(); await sleep(2000)
    const had = leavings()
    sh(`touch ${HAND}/asks/pull`)
    await until('the app is not in front', () => leavings() > had, 20)
    await sleep(4000)
    assert.equal(await on('own', 'document.hidden ? 1 : 0'), 0, 'the app was gone, not only covered')
    sh(`touch ${HAND}/asks/push`); await sleep(2000); front()
    await until('Cancel', () => box.cancel(text))
    await on('own', '(window.fetch = window.__fetch, 1)')
    await sleep(8000)
    assert.equal(await atHub(text), false)
    assert.deepEqual(await box.rows(text), [])
  })

  // From Files, the camera or pasted: only the page can read them, and it puts them aside one after the other.
  await test('four files of 20 MB the page holds, another app in front: how much the app has as he leaves', async () => {
    const text = 'HELD', size = 20_000_000, way = 'another app in front'
    line.is(1_000_000)
    await box.write(text)
    for (let n = 0; n < 4; n++) {
      await box.file(`held-${n}.bin`, size + n)
      await until('the files in the box', () => on('own', `document.querySelectorAll('.upload-row > .upload-thumb').length === ${n + 1} ? 1 : 0`))
    }
    sh(`(for i in $(seq 400); do echo "$(/usr/bin/python3 -c 'import time; print(int(time.time() * 1000))') $(find config/away -name '*.kept' -not -name 'left behind*' -exec stat -f %z {} + 2>/dev/null | tr '\n' ' ')"; sleep 0.1; done) >${HAND}/aside 2>&1 &`)
    await sendAndLeave(way, box.press)
    const took = await within(text, 900, () => inChat(text)).finally(() => back(way))
    const gone = await leftAfter(), pressed = Number(await on<string>('own', `localStorage.getItem('pressed')`))
    const seen = sh(`cat ${HAND}/aside`).split('\n').map((l) => l.trim().split(' ').map(Number)).map(([at, ...sizes]) => ({ ms: at! - pressed, sum: sizes.reduce((a, b) => a + b, 0), files: sizes.length }))
    const left = words('he leaves').find((l) => l.time > pressed)!.time - pressed
    const most = Math.max(...seen.map((s) => s.sum)), then = seen.filter((s) => s.ms <= left).at(-1)
    await once(text)
    assert.deepEqual((await files(text)).sort(), [0, 1, 2, 3].map((n) => hashOf(size + n)).sort())
    return `${gone}; aside as he left: ${Math.round((then?.sum ?? 0) / 1e6)} MB in ${then?.files ?? 0} files; at most ${Math.round(most / 1e6)} MB, by ${seen.find((s) => s.sum === most)!.ms} ms; in the chat after ${took} s`
  })

  await test('three photos, away and back at once, and taken back: nothing of them stays with iOS', async () => {
    const text = 'BACK SOON', way = 'another app in front'
    line.is(125_000)
    await box.write(text); await box.library('Photo', 3, 2); await sendAndLeave(way, box.press)
    await back(way); await sleep(1000)
    await until('Cancel', () => box.cancel(text))
    await sleep(3000)
    const up = line.up()
    // He leaves again: what iOS was to begin half a minute after the first time would show now.
    sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
    await sleep(45_000)
    const more = line.up() - up
    front(); await until('the page', () => on('own', '1'), 30)
    assert.equal(await inChat(text), false)
    assert.ok(more < 100_000, `${more} bytes went up after he took it back`)
    assert.equal(sh('find config/away -name "*.rest" 2>/dev/null | wc -l').trim(), '0')
    // They are his again to send or not.
    assert.equal(await box.empty(), 3)
    return `${more} bytes went up in the 45 s after`
  })

  await test('photos taken back with no line, and the app ends: the hub lets go of them once the app is there again', async () => {
    const text = 'NOT AFTER ALL', open = async () => (await (A.hub.attachments.parts as unknown as { unfinished(): Promise<Map<string, string>> }).unfinished()).size
    const had = await open()
    line.is(125_000)
    await box.write(text); await box.library('Photo', 3, 2); await box.send()
    await until('all three begun at the hub', async () => await open() === had + 3)
    // Long enough for the tries under way to fail: nobody but the app knows of those uploads then.
    line.gone(true); await sleep(20_000)
    await until('Cancel', () => box.cancel(text)); await sleep(5000)
    const during = await open()
    kill(); line.gone(false)
    await stop(); await start(true); await signedIn()
    await until('the hub has let go of them', async () => await open() === had, 60)
    assert.equal(during, had + 3)
    assert.equal(await inChat(text), false)
    await on('own', `(location.hash = '#/c/${work}', 1)`)
    await box.empty()
  })

  // What a phone's log has to tell apart: the app refused, or iOS ended it. Here the app refuses for certain.
  await test('another computer answers at the address as iOS begins: the log says who ended it, and it arrives in the end', async () => {
    const text = 'STRANGER', way = 'another app in front', folder = fs.mkdtempSync('/tmp/vocorum-stranger-')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=example.com', '-keyout', `${folder}/key`, '-out', `${folder}/cert`], { stdio: 'ignore' })
    const stranger = tls.createServer({ key: fs.readFileSync(`${folder}/key`), cert: fs.readFileSync(`${folder}/cert`) }, (socket) => socket.on('error', () => {})).on('tlsClientError', () => {})
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve))
    line.is(125_000)
    try {
      await box.write(text); await box.library('Photo', 1, 2); await sendAndLeave(way, box.press)
      // Not before the app has stopped: it knows a stranger too, and would tell him.
      await sleep(28_000 - (Date.now() - at))
      line.leads((stranger.address() as { port: number }).port)
      await until('iOS has asked', () => said().some((l) => l.includes('refused')), 60)
    } finally { line.leads(0) }
    const took = await within(text, 400, () => inChat(text)).finally(() => back(way))
    stranger.close(); fs.rmSync(folder, { recursive: true })
    const lines = said(), refused = lines.find((l) => l.includes('refused'))!
    assert.match(refused, /-999.*refused: certificate -?\d+/)
    assert.ok(!/he was back|the app was done|a newer one stands/.test(refused), refused)
    return `in the chat after ${took} s; ${refused}`
  })

  // As a phone takes them: HEIC of 12 megapixels, which the app sends as JPEG. Ten more pictures from here on.
  for (const count of [3, 10]) await test(`${count} photos picked and sent at once, another app in front: how long the app takes to have them ready`, async () => {
    const text = `READY ${count}`, way = 'another app in front'
    await box.empty()
    const had = Number(await on<number>('own', `document.querySelectorAll('.attach-tile[aria-label^=Photo]').length`))
    sh(`for i in $(seq ${count}); do f=${HAND}/photo-$i
      /opt/homebrew/bin/ffmpeg -v error -y -f lavfi -i "testsrc2=size=4032x3024:rate=1:duration=1,noise=alls=12:allf=t:all_seed=$((i * 7 + ${count}))" -frames:v 1 "$f.png" </dev/null
      sips -s format heic "$f.png" --out "$f.heic" >/dev/null; xcrun simctl addmedia "$udid" "$f.heic" >/dev/null; rm "$f.png" "$f.heic"; done; sleep 2`)
    line.is(GOOD)
    await box.relist(had + count)
    await box.write(text); await box.library('Photo', count); await sendAndLeave(way, box.press)
    const took = await within(text, 400, () => inChat(text)).finally(() => back(way))
    const gone = await leftAfter(), pressed = Number(await on<string>('own', `localStorage.getItem('pressed')`))
    const made = [...words('ready before Send'), ...words('written for an upload')].sort((a, b) => a.time - b.time)
    const each = made.map((l) => Number(/(\d+) ms/.exec(l.text)![1])), lines = said()
    await once(text)
    assert.equal((await messages(text))[0]!.attachments.length, count)
    for (let n = 1; n <= count; n++) assert.ok(lines.some((l) => l.includes(`file ${n} of ${count};`)) || took < 5, `iOS never had file ${n}: ${lines.join(' | ')}`)
    return `${gone}; ${made.filter((l) => l.time <= pressed).length} ready before Send, the last ${Math.max(0, made.at(-1)!.time - pressed)} ms after it; ${Math.min(...each)} to ${Math.max(...each)} ms each; in the chat after ${took} s`
  })

  // Over a line that is there already iOS may begin without asking the app about the certificate (Away.swift).
  console.log(`      iOS asked ${all.filter((l) => l.includes('asked') && !l.includes('unasked')).length} times, went unasked ${all.filter((l) => l.includes('unasked')).length} times`)

  await test('nothing of them is left in the app', async () => {
    assert.equal(sh('find config/away -type f 2>/dev/null | wc -l').trim(), '0')
  })
  sh(`rm -rf ${HAND}`)
}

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
import { photoSays } from './photo-says.ts'
import type { Kit } from './homes.ts'
import { HAND, startHand } from './ios-hand.ts'

const mac = process.env['VOCORUM_E2E_MAC'] ?? 'mac'
/** 1 Mbit/s, a phone's line on a bad day; and one for a film. */
const WEAK = 125_000, GOOD = 4_000_000
type Way = 'another app in front' | 'the phone locked'
const WAYS: Way[] = ['another app in front', 'the phone locked']

export async function left(kit: Kit, sh: (script: string) => string) {
  const { A, work, on, until, sleep, check, open: start, signedIn, stop } = kit
  const { messages, back: front, kill, picture, box, hashes, hashOf } = his(kit, sh)
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1]!.split('|') : ['']

  // The phone's side button (ios-hand).
  startHand(sh, mac)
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
  const wakings = () => words('iOS woke the app').length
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
      let woken = 0
      const took = await within(text, 400, () => inChat(text)).finally(() => { woken = wakings(); return back(way) })
        // What is still under way would count as the next case's.
        .catch(async (e: unknown) => { await within(text, 700, () => inChat(text)).catch(() => 0); throw new Error(`${(e as Error).message}; woken ${woken} times`) })
      const gone = await leftAfter(), lines = said(); await once(text)
      assert.deepEqual((await files(text)).sort(), [...large].sort())
      for (const n of [1, 2, 3]) assert.ok(lines.some((l) => l.includes(`file ${n} of 3; made in front`)), `iOS never had file ${n} from in front: ${lines.join(' | ')}`)
      return `${gone}, all three begun after ${begun} s, in the chat after ${took} s, woken ${woken} times; ${carried()}`
    })

    // A second request waits beside each of iOS's (AwayNet.swift). It must not end one that is only slow.
    if (way === 'another app in front') await test(`three photos of 6 MB over a slow line that holds, ${way}`, async () => {
      line.is(WEAK)
      const text = `SLOW ${way}`
      await box.write(text); await box.library('Photo', 3, 2); await sendAndLeave(way, box.press)
      let woken = 0
      const took = await within(text, 400, () => inChat(text)).finally(() => { woken = wakings(); return back(way) })
      const lines = said(), carriedAll = ups.at(-1)!.bytes; await once(text)
      assert.deepEqual((await files(text)).sort(), [...large].sort())
      assert.equal(lines.filter((l) => l.includes('second request')).length, 0, lines.join(' | '))
      assert.deepEqual(words('the second requests').map((l) => /dropped/.test(l.text)), [true])
      assert.ok(carriedAll < 1.35 * 3 * 6_051_148, `${carriedAll} bytes went up`)
      return `in the chat after ${took} s, woken ${woken} times; ${carried()}`
    })

    // Under iOS the line stands still and nobody hears of it: the second ones take over. He was back in between, and gone again
    // at once; or iOS ends the app right after, and the line breaks once more.
    if (way === 'another app in front') for (const then of ['he was back and gone again at once', 'iOS ends the app then']) await test(`three photos of 6 MB, and the line stands still, ${then}`, async () => {
      line.is(250_000)
      const text = `STILL ${then}`, ends = then.startsWith('iOS'), chosen = () => words('the second requests').map((l) => l.text)
      await box.write(text); await box.library('Photo', 3, 2); await sendAndLeave(way, box.press)
      if (!ends) { await sleep(8000); sh('xcrun simctl launch "$udid" dev.xipz.vocorum >/dev/null; xcrun simctl launch "$udid" com.apple.Preferences >/dev/null') }
      await sleep(40_000)
      const still = line.up()
      line.stuck(true)
      try { await until('the second ones asked', () => chosen().length > 0, 200) } finally { line.stuck(false) }
      const after = Math.round((Date.now() - at) / 1000), passed = line.up() - still
      if (ends) { await sleep(3000); kill(); await sleep(2000); line.gone(true); setTimeout(() => line.gone(false), 3000) }
      let woken = 0
      const took = await within(text, 500, () => inChat(text)).finally(async () => {
        woken = wakings()
        if (!ends) return back(way)
        await stop(); await start(true); await signedIn()
        await on('own', `(location.hash = '#/c/${work}', 1)`)
      })
      const lines = said(), all = ups.at(-1)!.bytes; await once(text)
      assert.deepEqual((await files(text)).sort(), [...large].sort())
      // The line breaks once more after iOS ended the app: the new start may have to choose again.
      assert.match(chosen()[0]!, /[1-3] take over/); assert.ok(chosen().length <= (ends ? 2 : 1), chosen().join(' | '))
      const what = `${chosen()[0]}; asked by ${after} s after Send, ${passed} bytes while it stood still; in the chat after ${took} s, woken ${woken} times; ${Math.round(all / 1000)} kB in all`
      assert.ok(all < 2.2 * 3 * 6_051_148, `${what}: ${lines.join(' | ')}`)
      return what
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

  await test('a tap beside the clock reaches the page', async () => {
    await on('own', `(window.__tapped = 0, addEventListener('vocorum:status-tap', () => window.__tapped++), 1)`)
    sh(`touch ${HAND}/asks/clock`)
    await until('the tap', () => on('own', 'window.__tapped'), 10)
    await sleep(1000)
    assert.equal(await on('own', 'window.__tapped'), 1)
    // Over the page stand his photos: the tap is for them.
    await on('own', `(window.__TAURI_INTERNALS__.invoke('photos_pick').catch(() => {}), 1)`); await sleep(3000)
    sh(`touch ${HAND}/asks/clock`); await sleep(3000)
    assert.equal(await on('own', 'window.__tapped'), 1)
    sh(`touch ${HAND}/asks/pick`); await sleep(5000)
  })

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
    // It is his again, and would lie in the box of the next case.
    await box.out('plan.bin')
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

  // After 22 s iOS asks for them, and the app stops or has just stopped.
  for (const [how, after] of [['at once', 0], ['after 22 s', 22_000]] as const) await test(`three photos, away and back ${how}, and taken back: nothing of them stays with iOS`, async () => {
    const text = `BACK SOON ${after}`, way = 'another app in front'
    const open = async () => (await (A.hub.attachments.parts as unknown as { unfinished(): Promise<Map<string, string>> }).unfinished()).size, had = await open()
    line.is(125_000)
    await box.write(text); await box.library('Photo', 3, 2); await sendAndLeave(way, box.press)
    await sleep(after)
    await back(way); await sleep(1000)
    await until('Cancel', () => box.cancel(text))
    // The words are in the box at once, the files a moment later.
    const again = Date.now(), inBox = () => on<number>('own', `document.querySelectorAll('.upload-row > .upload-thumb').length`)
    while (Number(await inBox()) < 3 && Date.now() - again < 15_000) await sleep(100)
    const lay = Number(await inBox())
    if (lay !== 3) {
      const words = await on<string>('own', `document.querySelector('.composer textarea').value`), row = await box.rows(text)
      await sleep(30_000)
      assert.fail(`${lay} of three in the box again after 15 s, ${await inBox()} after 45 s; the words there: ${words?.includes(text)}; in the chat still: ${row.length}`)
    }
    const took = Date.now() - again
    // They are his again to send or not, and go up while they lie in the box: out of it, nothing is left to send.
    assert.equal(await box.empty(), 3)
    await sleep(3000)
    const up = line.up(), then = await open() - had
    // He leaves again: what iOS was to begin half a minute after the first time would show now.
    sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
    await sleep(45_000)
    const more = line.up() - up
    front(); await until('the page', () => on('own', '1'), 30)
    assert.equal(await inChat(text), false)
    assert.ok(more < 100_000, `${more} bytes went up after he took it back; begun at the hub and not over: ${then} as he left`)
    assert.deepEqual([then, await open() - had], [0, 0], 'begun at the hub and not over, as he left and now')
    assert.equal(sh('find config/away -name "*.rest" 2>/dev/null | wc -l').trim(), '0')
    return `in the box again after ${took} ms; ${more} bytes went up in the 45 s after`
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

  // Picked, a photo goes up while it lies in the box (web/src/draft.ts `ahead`). An app before `photos-keep` has this page too.
  const SIX = 6_051_148
  const hubHas = async () => {
    const parts = A.hub.attachments.parts as unknown as { dir: string; unfinished(): Promise<Map<string, string>>; loose(): Promise<Map<string, string>> }
    const rows = (await A.hub.store.db.execute('SELECT COUNT(*) AS n FROM attachments')).rows[0] as unknown as { n: number }
    return { open: (await parts.unfinished()).size, lying: (await parts.loose()).size, files: fs.existsSync(parts.dir) ? fs.readdirSync(parts.dir).sort().join() : '', known: Number(rows.n) }
  }
  /** Nothing of the case before lies in it. */
  const inBox = (what: string, does: () => Promise<unknown>, name = 'in the box') => test(`${name}: ${what}`, async () => {
    front(); await until('the page', () => on('own', `(window.fetch = window.__fetch ?? window.fetch, location.hash = '#/c/${work}', 1)`), 30)
    await box.empty()
    return does()
  })
  /** Until so much of what is picked now has gone up. */
  const upBy = async (from: number, bytes: number) => {
    await until(`${bytes} bytes gone up`, () => line.up() - from > bytes, 60)
    assert.equal(await on('own', `document.querySelectorAll('.upload-row > .upload-thumb.busy, .upload-row > .upload-thumb.failed, .upload-row > .upload-thumb.waiting').length`), 0, 'the box says something of it')
  }

  await inBox('a photo of 6 MB, sent as soon as it is picked, and sent when it has lain there', async () => {
    line.is(500_000)
    const took: number[] = [], after: number[] = []
    for (const lies of [false, true]) {
      const text = lies ? 'LAY THERE' : 'SENT AT ONCE', had = await hubHas()
      await box.write(text); await box.library('Photo', 1, 2)
      if (lies) await until('it is whole at the hub', async () => (await hubHas()).lying === had.lying + 1, 60)
      assert.equal(await inChat(text), false)
      at = Date.now(); ups = []; before = line.up()
      await box.send()
      took.push(await within(text, 60, () => inChat(text))); after.push(line.up() - before)
      await once(text)
      assert.ok(large.includes((await files(text))[0]!)); assert.equal((await files(text)).length, 1)
      assert.deepEqual([(await hubHas()).open, (await hubHas()).lying], [had.open, had.lying])
    }
    assert.ok(took[1]! < 3 && after[1]! < 300_000, `${took[1]} s, ${after[1]} bytes after Send`)
    return `in the chat ${took[0]} s after Send when sent at once, ${took[1]} s when it had lain there; ${after[0]} and ${after[1]} bytes went up after Send`
  })

  await inBox('a photo taken out again, half way and when it is whole: the hub has nothing of it', async () => {
    const said: string[] = []
    for (const whole of [false, true]) {
      line.is(whole ? GOOD : 250_000)
      const had = await hubHas(), from = line.up()
      await box.write(''); await box.library('Photo', 1, 2)
      if (whole) await until('it is whole at the hub', async () => (await hubHas()).lying === had.lying + 1, 60)
      else { await upBy(from, 2_000_000); assert.equal((await hubHas()).open, had.open + 1) }
      assert.equal(await box.empty(), 1)
      const out = Date.now()
      await until('the hub has nothing of it', async () => JSON.stringify(await hubHas()) === JSON.stringify(had), 40).catch(async (e: unknown) => { throw new Error(`${JSON.stringify(had)} became ${JSON.stringify(await hubHas())}. ${(e as Error).message}`) })
      const gone = (Date.now() - out) / 1000
      await sleep(3000)
      const up = line.up()
      await sleep(12_000)
      assert.deepEqual(await hubHas(), had)
      assert.ok(line.up() - up < 60_000, `${line.up() - up} bytes went up after it was out`)
      said.push(`${whole ? 'whole' : 'half way'}: gone at the hub after ${gone.toFixed(1)} s, ${line.up() - up} bytes in the 12 s after`)
    }
    return said.join('; ')
  })

  if ((await on<string[]>('own', `fetch('/app/info').then((r) => r.json()).then((i) => i.features)`))!.includes('photos-keep')) await inBox('on a slow line a photo makes room for words in another chat, and goes on from there', async () => {
    const other = (await A.hub.twin.simulateChannelCreate({ guildId: A.hub.options.config.guildId, name: 'other', type: 0 })).id
    const there = async (text: string) => (await A.hub.twin.prisma.message.count({ where: { channelId: other, content: text } })) > 0
    line.is(WEAK)
    const had = await hubHas(), from = line.up(), text = 'MADE ROOM'
    await box.write(text); await box.library('Photo', 1, 2)
    await upBy(from, 1_000_000)
    // His words take twelve seconds: long enough to see the line stand still.
    await on('own', `(window.__fetch ??= window.fetch, window.fetch = async (to, how) => { if (/channels\\/${other}\\/messages/.test(String(to.url ?? to)) && how?.method === 'POST') await new Promise((r) => setTimeout(r, 12000)); return window.__fetch(to, how) }, 1)`)
    await box.write('WORDS MEANWHILE', other); await box.send()
    const flow: number[] = []
    for (let i = 0; i < 12; i++) { const up = line.up(); await sleep(2000); flow.push(Math.round((line.up() - up) / 1000)) }
    await on('own', '(window.fetch = window.__fetch, 1)')
    await until('the words', () => there('WORDS MEANWHILE'))
    await until('it is whole at the hub', async () => (await hubHas()).lying === had.lying + 1, 90)
    const all = line.up() - from
    await on('own', `(location.hash = '#/c/${work}', 1)`)
    await until('Send', () => on('own', box.press))
    at = Date.now(); ups = []; before = line.up()
    const took = await within(text, 30, () => inChat(text)); await once(text)
    assert.ok(large.includes((await files(text))[0]!))
    const kB = `kB up in each two seconds from his Send on: ${flow.join(' ')}`
    assert.ok(Math.min(...flow.slice(1, 5)) < 25, `it did not stop: ${kB}`)
    assert.ok(all < 1.3 * SIX, `${all} bytes for one photo: ${kB}`)
    return `${kB}; ${Math.round(all / 1000)} kB in all, in the chat ${took} s after Send`
  })

  for (const away of [8, 60]) await inBox(`a photo half up, the app left for ${away} s before Send, back, and Send`, async () => {
    line.is(250_000)
    const had = await hubHas(), from = line.up(), text = `LEFT FIRST ${away}`
    await box.write(text); await box.library('Photo', 1, 2)
    await upBy(from, 1_000_000)
    sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
    const flow: number[] = []
    for (let i = 0; i < away / 4; i++) { const up = line.up(); await sleep(4000); flow.push(Math.round((line.up() - up) / 1000)) }
    assert.equal(await inChat(text), false)
    front(); await until('the page', () => on('own', '1'), 30)
    await sleep(1000)
    at = Date.now(); ups = []; before = line.up()
    await box.send()
    const took = await within(text, 120, () => inChat(text)), all = line.up() - from; await once(text)
    assert.ok(large.includes((await files(text))[0]!)); assert.equal((await files(text)).length, 1)
    assert.deepEqual([(await hubHas()).open, (await hubHas()).lying], [had.open, had.lying])
    const said = `kB up in each four seconds away: ${flow.join(' ')}; in the chat ${took} s after Send; ${Math.round(all / 1000)} kB in all`
    assert.ok(all < 1.5 * SIX, said)
    return said
  })

  // What he has not sent rests while he is away, with the app and with iOS, which would begin half a minute after he left. An
  // app that cannot pause a photo (before `photos-keep`) brings the one on its way to its end, and none after it.
  const pauses = (await on<string[]>('own', `fetch('/app/info').then((r) => r.json()).then((i) => i.features)`))!.includes('photos-keep')
  for (const [kind, count, away] of [['Photo', 1, 8], ['Photo', 1, 90], ['Photo', 3, 90], ['Video', 1, 60]] as const) await inBox(`${count} ${kind === 'Photo' ? 'of 6 MB' : 'film of 26 MB'} half up, the app left without Send for ${away} s, back, and Send`, async () => {
    const film = kind === 'Video', size = film ? 26_000_000 : SIX
    line.is(film ? 1_000_000 : count > 1 ? WEAK : 250_000)
    const had = await hubHas(), from = line.up(), text = `NOT YET ${kind} ${count} ${away}`
    await box.write(text); await box.library(kind, count, film ? SMALL.at : 2)
    await upBy(from, film ? 5_000_000 : 1_500_000)
    sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
    const flow: number[] = []
    for (let i = 0; i < away / 2; i++) { const up = line.up(); await sleep(2000); flow.push(Math.round((line.up() - up) / 1000)) }
    const then = line.up(), told = said(), has = await hubHas(), whole = has.lying - had.lying
    assert.equal(await inChat(text), false)
    if (count > 1) line.is(GOOD)
    front(); await until('the page', () => on('own', '1'), 30)
    // A photo goes on by itself, before Send; a film with Send.
    if (!film && whole < count) await until('it goes on', () => line.up() - then > 500_000, 20)
    else await sleep(4000)
    const alone = line.up() - then
    at = Date.now(); ups = []; before = line.up()
    await box.send()
    const took = await within(text, 120, () => inChat(text)), all = line.up() - from; await once(text)
    const got = await files(text)
    assert.equal(got.length, count); assert.equal(new Set(got).size, count)
    assert.ok(got.every((hash) => (film ? [SMALL.hash] : large).includes(hash)))
    assert.deepEqual([(await hubHas()).open, (await hubHas()).lying], [had.open, had.lying])
    const what = `kB up in each two seconds away: ${flow.join(' ')}; whole by then: ${whole}; ${Math.round(alone / 1000)} kB back in the app before Send, in the chat ${took} s after it; ${Math.round(all / 1000)} kB in all for ${Math.round(count * size / 1000)}; ${told.join(' | ') || 'nothing given to iOS'}`
    if (pauses || film) assert.ok(flow.slice(2).reduce((a, b) => a + b, 0) < 100, `it went on while he was away: ${what}`)
    else assert.ok(whole + has.open - had.open <= 1, `more than the one on its way: ${what}`)
    // iOS begins where the hub was as he left, and the app goes on beside it for some seconds.
    assert.ok(all < (film ? 1.5 : 1.3) * count * size, what)
    return what
  }, 'not sent')

  for (const count of [1, 3]) await inBox(`${count} of 6 MB, the first half up, Send and away at once`, async () => {
    line.is(250_000)
    const way = 'another app in front', had = await hubHas(), from = line.up(), text = `HALF UP ${count}`
    await box.write(text); await box.library('Photo', count, 2)
    await upBy(from, 2_500_000)
    await sendAndLeave(way, box.press)
    const took = await within(text, 400, () => inChat(text)).finally(() => back(way)), all = line.up() - from
    const gone = await leftAfter(); await once(text)
    const got = await files(text)
    assert.equal(got.length, count); assert.ok(got.every((hash) => large.includes(hash)) && new Set(got).size === count)
    assert.deepEqual([(await hubHas()).open, (await hubHas()).lying], [had.open, had.lying])
    const said = `${gone}, in the chat after ${took} s; ${Math.round(all / 1000)} kB in all for ${Math.round(count * SIX / 1000)}`
    assert.ok(all < 1.5 * count * SIX, said)
    return said
  })

  // On mobile data a large photo goes up smaller, where the page asks for it (`photos-size`). As a phone takes them: HEIC of 36
  // megapixels, 6 MB each as the app sends them today. The line is as his was: 340 kB/s for all connections together.
  const LINE = 340_000, PHONE = { longest: 3840, quality: 0.8 }
  const features = await on<string[]>('own', `fetch('/app/info').then((r) => r.json()).then((i) => i.features)`)
  let added = 0, grain = 0
  /** With as much noise as makes them 6 MB as the app sends them today. */
  const heic = (count: number) => {
    const picture = (noise: string, seed: string, file: string) => `/opt/homebrew/bin/ffmpeg -v error -y -f lavfi -i "testsrc2=size=4536x8064:rate=1,noise=alls=${noise}:allf=t:all_seed=${seed}" -frames:v 1 "${file}" </dev/null`
    grain ||= Number(sh(`f=${HAND}/large; for n in 2 3 4 5 6 8 10 12 16; do ${picture('$n', '1', '$f.png')}; sips -s format jpeg -s formatOptions 90 "$f.png" --out "$f.jpg" >/dev/null; [ $(stat -f %z "$f.jpg") -gt 5500000 ] && break; done; rm "$f.png" "$f.jpg"; echo $n`))
    sh(`for i in $(seq ${count}); do f=${HAND}/large-$i
      ${picture(String(grain), `$((i + ${added}))`, '$f.png')}
      sips -s format heic "$f.png" --out "$f.heic" >/dev/null; xcrun simctl addmedia "$udid" "$f.heic" >/dev/null; rm "$f.png" "$f.heic"; done; sleep 2`)
    added += count
  }
  /** What he chose in Settings: the size of a phone's photo on mobile data for always, or the original. */
  const asks = (form: typeof PHONE | null) => on('own', `(localStorage.setItem('photos:quality', '${form ? 'saver' : 'best'}'), 1)`)
  const fileAt = async (id: string) => fs.readFileSync(A.hub.attachments.fileOf((await A.hub.attachments.known(id))!))
  /** Of what came: how large each is, its sides, and what it says beside. */
  const came = async (text: string) => Promise.all((await messages(text))[0]!.attachments.map(async ({ id }) => { const bytes = await fileAt(id); return { size: bytes.length, ...photoSays(bytes) } }))
  const kb = (bytes: number) => Math.round(bytes / 1000)
  const sized = async (what: string, does: () => Promise<unknown>) => { if (features?.includes('photos-size')) await inBox(what, () => does().finally(() => on('own', `(localStorage.removeItem('photos:quality'), 1)`)), 'size') }
  /** Until the sheet lists all there are; a new Simulator has some of its own. */
  const listed = async () => box.relist(Number(await on<number>('own', `window.__TAURI_INTERNALS__.invoke('photos_recent', { limit: 60 }).then((all) => all.filter((one) => one.kind === 'image').length)`)))
  if (only.some((one) => one.startsWith('size') || one.startsWith('early'))) heic(8)

  await sized('PNG and what is small already goes byte for byte, a picked one is made smaller as one of the library', async () => {
    line.is(GOOD); await asks(PHONE)
    const text = 'BYTE FOR BYTE'
    await listed(); await box.write(text); await box.library('Photo', 3, 8 + 2)
    at = Date.now(); ups = []; before = line.up()
    await box.send(); await within(text, 60, () => inChat(text)); await once(text)
    assert.deepEqual((await files(text)).sort(), [...large].sort())
    await on('own', `(window.__p = {}, window.__TAURI_INTERNALS__.invoke('photos_pick').then((p) => { window.__p.picked = p }, (e) => { window.__p.failed = String(e) }), 1)`)
    await sleep(3000); sh(`touch ${HAND}/asks/pick`)
    const sizes: number[] = []
    try { await until('it is picked', () => on('own', `window.__p.picked ? window.__p.picked.length : window.__p.failed ? (() => { throw new Error(window.__p.failed) })() : 0`), 40) } catch (e) { throw new Error(`${e}\n${sh(`head -c 6000 ${HAND}/asks/picker.txt || true`)}`) }
    for (const form of [null, PHONE]) {
      await on('own', `(() => {
        window.__p.done = window.__p.failed = undefined
        const progress = '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback(() => {})
        window.__TAURI_INTERNALS__.invoke('photos_upload', { id: window.__p.picked[0].id, token: 'picked-${form ? 1 : 0}', progress, parts: 'box:picked-${form ? 1 : 0}', ...${JSON.stringify(form ?? {})} }).then((d) => { window.__p.done = d }, (e) => { window.__p.failed = JSON.stringify(e) })
        return 1
      })()`)
      sizes.push((await until('it is up', () => on<number>('own', `window.__p.failed ? -1 : window.__p.done?.size ?? 0`), 60))!)
    }
    assert.ok(sizes[0]! > 4_000_000 && sizes[1]! > 0 && sizes[1]! < sizes[0]! / 2, sizes.join())
    return `picked: ${sizes.map(kb).join(' kB as it is, ')} kB smaller`
  })

  for (const away of [54, 1]) for (const form of [null, PHONE]) await sized(`eight of 6 MB, the phone put away ${away} s after Send, ${form ? 'smaller' : 'as today'}`, async () => {
    line.is(LINE, true); await asks(form)
    const text = `EIGHT ${away} ${form ? 'SMALLER' : 'TODAY'}`, way = 'another app in front', from = line.up()
    await listed(); await box.write(text); await box.library('Photo', 8)
    if (away > 1) {
      at = Date.now(); ups = []; before = line.up()
      await box.send()
      while (Date.now() - at < away * 1000 && !(await inChat(text))) await sleep(200)
      sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
    } else await sendAndLeave(way, box.press)
    const took = await within(text, 600, () => inChat(text)).finally(() => (away > 1 ? front() : back(way))), all = line.up() - from
    await until('the page', () => on('own', '1'), 30); await once(text)
    const got = await came(text), sizes = got.map((one) => one.size)
    assert.equal(got.length, 8)
    assert.ok(got.every((one) => one.sides === (form ? '2160x3840' : '4536x8064')), JSON.stringify(got))
    return `in the chat ${took} s after Send; ${kb(Math.min(...sizes))} to ${kb(Math.max(...sizes))} kB each, ${kb(all)} kB in all for ${kb(sizes.reduce((a, b) => a + b))}`
  })

  if (features?.includes('photos-size')) await test('size: what the phone is connected over is told as a page begins, loaded anew and after he was away', async () => {
    const now = () => on<string>('own', `fetch('/app/info').then((r) => r.json()).then((i) => String(i.network))`), told: string[] = [], early: number[] = []
    for (let i = 0; i < 5; i++) {
      await stop(); from = sh("date '+%Y-%m-%d %H:%M:%S'"); began = Date.parse(`${from} ${zone}`); await start(true); await signedIn()
      told.push((await now())!); early.push(words('before iOS has said it').length)
    }
    await on('own', '(setTimeout(() => location.reload(), 100), 1)'); await sleep(2000); await signedIn(); told.push((await now())!)
    sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null'); await sleep(5000); front(); await until('the page', () => on('own', '1'), 30); told.push((await now())!)
    assert.ok(told.every((path) => /^up (wifi|wired|other)(,(wired|other))*$/.test(path) && path === told[0]), told.join('; '))
    return `${told[0]}, seven times; asked for too early at the five starts: ${early.join(' ')}`
  })

  // Another form would be another upload at the hub under the same name, and what is up of the first is lost.
  for (const [first, then, how] of [[PHONE, null, 'a pause'], [null, PHONE, 'a pause'], [PHONE, null, 'a new start of the app']] as const) await sized(`half up ${first ? 'smaller' : 'as it is'}, then ${how} and he chooses the other: it goes on as it began, one upload at the hub`, async () => {
    const text = `HELD ${first ? 'SMALLER' : 'AS IT IS'} ${how}`, had = await hubHas(), whole = first ? 1_000_000 : 6_000_000
    line.is(whole / 12, true); await asks(first)
    await listed(); await box.write(text)
    const from = line.up()
    await box.library('Photo', 1); await upBy(from, whole * 0.45)
    const once1 = await hubHas()
    await asks(then)
    if (how === 'a pause') {
      sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null'); await sleep(6000); front(); await until('the page', () => on('own', '1'), 30)
    } else { await sleep(1500); kill(); await stop(); await start(true); await signedIn(); await on('own', `(location.hash = '#/c/${work}', 1)`) }
    await sleep(2000)
    const twice = await hubHas()
    at = Date.now(); ups = []; before = line.up()
    await box.send(); const took = await within(text, 60, () => inChat(text)); await once(text)
    const [got] = await came(text), all = line.up() - from, end = await hubHas()
    assert.equal(got!.sides, first ? '2160x3840' : '4536x8064')
    assert.deepEqual([once1.open - had.open, twice.open - had.open + twice.lying - had.lying, end.open - had.open, end.lying - had.lying], [1, 1, 0, 0])
    assert.ok(all < 1.35 * got!.size, `${kb(all)} kB went up for ${kb(got!.size)}`)
    return `in the chat ${took} s after Send; ${kb(all)} kB in all for ${kb(got!.size)}`
  })

  // The page keeps with each photo how it began (web/src/draft.ts `less`). The app does not go by that alone.
  await sized('half up smaller, then the page asks for the original under the same name, also after a new start: the app keeps to the first', async () => {
    const had = await hubHas(), from = line.up()
    const up = (token: string, form: typeof PHONE | null) => on('own', `(async () => {
      const inv = window.__TAURI_INTERNALS__.invoke, [photo] = await inv('photos_recent', { limit: 1 })
      window.__p = {}
      inv('photos_upload', { id: photo.id, token: '${token}', progress: '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback(() => {}), parts: 'box:held-form', ...${JSON.stringify(form ?? {})} }).then((d) => { window.__p.done = d }, (e) => { window.__p.failed = JSON.stringify(e) })
      return 1
    })()`)
    const rest = (token: string) => on('own', `window.__TAURI_INTERNALS__.invoke('photos_upload_cancel', { token: '${token}', keep: true, rest: true }).then(() => 1)`)
    line.is(80_000, true)
    await up('held-1', PHONE); await until('some of it is up', () => line.up() - from > 250_000, 60)
    await rest('held-1'); await sleep(1000)
    let was = line.up()
    await up('held-2', null); await until('more of it is up', () => line.up() - was > 200_000, 60)
    const second = await hubHas()
    await sleep(1500); kill(); await stop(); await start(true); await signedIn()
    line.is(GOOD)
    await up('held-3', null)
    const id = await until('it is whole', () => on<string>('own', `window.__p.failed ? 'failed ' + window.__p.failed : window.__p.done?.id ?? ''`), 60) as string
    const got = photoSays(await fileAt(id)), size = (await fileAt(id)).length, end = await hubHas(), all = line.up() - from
    assert.equal(got.sides, '2160x3840')
    assert.deepEqual([second.open - had.open, end.open - had.open, end.lying - had.lying], [1, 0, 1])
    assert.ok(all < 1.5 * size, `${kb(all)} kB went up for ${kb(size)}`)
    return `${got.sides}, ${kb(all)} kB in all for ${kb(size)}`
  })

  // As the page says it on mobile data: the size for all that lies in the box, and none for a film or a PNG as it sends them.
  if (features?.includes('photos-size')) await inBox('a film and a PNG got ready on mobile data are sent as they are, and nothing is read a second time, also as the line changes', async () => {
    line.is(GOOD); await sleep(1500)
    type Item = { id: string; kind: string; name: string }
    const all = (await on<Item[]>('own', `window.__TAURI_INTERNALS__.invoke('photos_recent', { limit: 60 })`))!
    const ids = [all.find((one) => one.kind === 'video')!.id, all.find((one) => /png$/i.test(one.name))!.id]
    const ready = (form: typeof PHONE | null) => on('own', `window.__TAURI_INTERNALS__.invoke('photos_ready', ${JSON.stringify({ ids, ...form })}).then(() => 1)`)
    const read = () => [...words('ready before Send'), ...words('written for an upload')].map((l) => l.text)
    await ready(PHONE); await until('both are ready', () => read().length >= 2, 60)
    for (const [i, id] of ids.entries()) {
      await on('own', `(() => {
        window.__p = {}
        window.__TAURI_INTERNALS__.invoke('photos_upload', { id: '${id}', token: 'ready-${i}', progress: '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback(() => {}), parts: 'box:ready-${i}' }).then((d) => { window.__p.done = d }, (e) => { window.__p.failed = JSON.stringify(e) })
        return 1
      })()`)
      const done = await until('it is whole', () => on<string>('own', `window.__p.failed ? 'failed ' + window.__p.failed : window.__p.done?.id ?? ''`), 300) as string // The way from the Mac itself can be slower than `line`.
      assert.match(done, /^\d+$/)
    }
    const sent = read(); await ready(null); await sleep(4000)
    const after = read(); await ready(PHONE); await sleep(4000)
    const back = read(), what = `read out by Send: ${sent.length}, after the line changed: ${after.length}, and back: ${back.length}; ${back.join(' | ')}`
    await on('own', `window.__TAURI_INTERNALS__.invoke('photos_ready', { ids: [] }).then(() => 1)`)
    assert.deepEqual([sent.length, after.length, back.length], [2, 2, 2], what)
    return what
  }, 'ready')

  // What goes up twice as iOS takes over, and how long all of it takes (`--only early`). `early`: whether the page lets iOS
  // begin at once; without that it goes as ever, and what an app that does not know the word makes of it.
  if (only.some((one) => /^(early|waits)/.test(one))) {
    const FAR = 5_000_000
    let ended = false
    /** `leaves`: after so many bytes he puts the phone away; `then`: what happens after that; `just`: before. */
    const goes = async (early: boolean, kind: 'Photo' | 'Video', count: number, older: number, leaves: number, rate: number, then: () => Promise<unknown> = async () => {}, just: () => Promise<unknown> = async () => {}) => {
      const text = `EARLY ${early} ${++presses}`
      const goesOn = line.up(); await sleep(3000)
      assert.ok(line.up() - goesOn < 500_000, 'something of the case before still goes up')
      line.is(rate, true, 60)
      await on('own', `(window.__was ??= window.fetch, window.fetch = (to, how) => window.__was.call(window, to, ${early} || !String(to?.url ?? to).includes('photos_upload') || typeof how?.body !== 'string' ? how : { ...how, body: how.body.replace('"early":true', '"early":false') }), 1)`)
      if (kind === 'Photo') await listed()
      await box.write(text)
      const from = line.up(), flow: [number, number][] = [], look = setInterval(() => flow.push([Date.now(), line.up() - from]), 20)
      try {
        await box.library(kind, count, older)
        at = Date.now(); ups = []; before = line.up()
        await box.send()
        while (line.up() - from < leaves && !(await inChat(text))) await sleep(20)
        assert.ok(!(await inChat(text)), 'all of it was there before he left')
        await just()
        sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
        const away = Date.now()
        await then()
        await within(text, 400, () => inChat(text))
        const end = Date.now()
        // The longest time without a byte of a file: what a connection costs is a few kB.
        let still = 0
        for (let [since, mark] = [away, 0], i = 0; i < flow.length; i++) {
          const [now, up] = flow[i]!
          if (now < away || now > end) { mark = up; continue }
          if (up > mark + 10_000) { since = now; mark = up }
          still = Math.max(still, now - since)
        }
        const each = Array.from({ length: Math.ceil((end - away) / 5000) }, (_, i) => { const by = (t: number) => flow.findLast(([at]) => at <= t)?.[1] ?? 0; return ((by(away + i * 5000 + 5000) - by(away + i * 5000)) / 5e6).toFixed(1) })
        if (ended) {
          ended = false
          await stop(); await start(true); await signedIn()
          await on('own', `(location.hash = '#/c/${work}', 1)`)
        } else { await sleep(3000); front(); await until('the page', () => on('own', '1'), 60) }
        await once(text)
        const all = line.up() - from, sum = (await came(text)).reduce((a, { size }) => a + size, 0)
        assert.equal((await files(text)).length, count)
        return { all, sum, still, said: `in the chat ${((end - away) / 1000).toFixed(1)} s after he left; at most ${(still / 1000).toFixed(1)} s without a byte; ${kb(all)} kB up for ${kb(sum)}, ${Math.round((all / sum - 1) * 100)} in a hundred twice; MB/s in each five seconds: ${each.join(' ')}\n        ${said().join('\n        ')}` }
      } finally { clearInterval(look); line.newStands(false); line.is(GOOD); await on('own', '(window.fetch = window.__was ?? window.fetch, 1)').catch(() => {}) }
    }
    const film = (early: boolean, then?: () => Promise<unknown>) => goes(early, 'Video', 1, 1, 10_000_000, FAR, then)
    // A film of 26 MB, most of it up as he leaves, and the line so slow by then that the app knows it (`--only waits`).
    // A piece of 4 MB takes 8 s there, and the app reckons over 10: after 12 s the fast line still counts, after 20 not.
    const slow = (rate: number, seconds = 12) => async () => { line.is(rate, true, 60); await sleep(seconds * 1000) }
    await test('waits: the app would need 45 s more: iOS goes on where the app stops, without a pause', async () => {
      const { still, said } = await goes(false, 'Video', 1, 0, 12_000_000, FAR, undefined, slow(250_000))
      assert.ok(still < 4000, said)
      return said
    })
    await test('waits: the app needs 22 s more and knows it: iOS does not even ask', async () => {
      const { all, sum, said } = await goes(false, 'Video', 1, 0, 5_800_000, FAR, async () => line.is(450_000, true, 60), slow(520_000, 20))
      assert.ok(all < sum * 1.08 && !/asked|let go/.test(said), said)
      return said
    })
    // As he leaves it looks like 29 s, so iOS may begin at 20. It asks, and by then the app is nearly through.
    await test('waits: the line gets faster after he left: iOS asks, and the app brings it to its end', async () => {
      const { all, sum, said } = await goes(false, 'Video', 1, 0, 5_500_000, FAR, async () => line.is(700_000, true, 60), slow(500_000))
      assert.ok(all < sum * 1.08, said)
      return said
    })
    // The early one's connection is there still as the other may begin, some two seconds before the app has it up. What iOS begins
    // on it goes without a question, and carries all that was missing as he left: this says what that costs.
    await test('waits: after an early one that stood, over its line, with a file nearly up', async () => {
      const { said } = await goes(true, 'Video', 1, 0, 4_000_000, FAR, async () => {
        line.is(650_000, true, 60)
        line.newStands(true)
        setTimeout(() => line.goesOn(), 9000)
      }, slow(400_000, 25))
      assert.match(said, /early stood/)
      return `${said.includes('unasked') ? 'iOS did not ask' : 'iOS asked, or never began it'}; ${said}`
    })
    for (const early of [false, true]) await test(`early ${early}: a film of 200 MB, he leaves after 10 MB`, async () => {
      const { all, sum, said } = await film(early)
      assert.ok(!early || all < sum * 1.2, said)
      return said
    })
    for (const early of [false, true]) await test(`early ${early}: three photos over a weak line, he leaves after 2 MB`, async () => (await goes(early, 'Photo', 3, 2, 2_000_000, LINE)).said)
    for (const early of [false, true]) await test(`early ${early}: eight photos over a good line, he leaves after 5 MB`, async () => (await goes(early, 'Photo', 8, 2, 5_000_000, FAR)).said)
    await test('early: iOS begins and nothing moves: the app goes on', async () => {
      line.newStands(false)
      const { said } = await film(true, async () => { line.newStands(true); setTimeout(() => line.newStands(false), 15_000) })
      assert.match(said, /early stood/)
      return said
    })
    await test('early: he is back after six seconds: the app goes on where iOS was', async () => {
      const { all, sum, said } = await film(true, async () => { await sleep(6000); front(); await until('the page', () => on('own', '1'), 30) })
      assert.ok(all < sum * 1.2, said)
      return said
    })
    for (const early of [false, true]) await test(`early ${early}: iOS ends the app twelve seconds after he left`, async () => {
      const { all, sum, said } = await film(early, async () => { await sleep(12_000); kill(); ended = true })
      // Started again from behind, the app leaves it to the one that goes.
      assert.ok(!early || (all < sum * 1.2 && /status 200.*early/.test(said) && !said.includes('status 409')), said)
      return said
    })
    // iOS asks while the app is still in sight: under Control Centre it is, for as long as the walk likes.
    await test('early: iOS asks before he is gone: it begins as he is', async () => {
      let had = 0
      const { all, sum, said } = await goes(true, 'Video', 1, 1, 10_000_000, FAR, async () => { await sleep(2000); sh(`touch ${HAND}/asks/push`) }, async () => {
        had = words('he leaves').length
        sh(`touch ${HAND}/asks/pull`)
        await until('Control Centre', () => words('he leaves').length > had, 20)
        await sleep(6000)
      })
      assert.ok(/early keeps it/.test(said) && all < sum * 1.35, said)
      return said
    })
    // So slow a line as he leaves that an early one is worth it, and a good one after.
    const slower = async () => { line.is(1_500_000, true, 60); await sleep(12_000) }
    await test('early: 60 MB are left, iOS ends the app after five seconds, and the early one is through before the other begins', async () => {
      let there = 0
      const { all, sum, said } = await goes(true, 'Video', 1, 1, 120_000_000, FAR, async () => {
        line.is(FAR, true, 60)
        const away = Date.now(), text = `EARLY true ${presses}`
        await sleep(5000); kill(); ended = true
        await within(text, 120, () => inChat(text))
        there = Math.round((Date.now() - away) / 1000)
        // The other one's time comes and goes.
        await sleep(Math.max(0, away + 60_000 - Date.now()))
      }, slower)
      assert.ok(there < 28 && all < sum * 1.2 && /status 200.*early/.test(said), `in the chat ${there} s after he left; ${said}`)
      return `in the chat ${there} s after he left, looked at until 60 s; ${said}`
    })
    await test('early: 60 MB are left, iOS ends the app, and the hub refuses the early one: the one that waits brings them', async () => {
      const { parts } = A.hub.attachments, part = parts.part
      let refused = 0, until = Infinity
      try {
        const { all, sum, said } = await goes(true, 'Video', 1, 1, 120_000_000, FAR, async () => {
          line.is(FAR, true, 60)
          parts.part = async function (...of) {
            if (!of[4] || refused) return await part.apply(this, of)
            refused = Date.now()
            ;(of[3] as unknown as { resume(): void }).resume()
            while (Date.now() < until) await sleep(100)
            throw new Error('refused by the walk')
          }
          await sleep(5000); kill(); ended = true
          until = Date.now() + 2000
        }, slower)
        assert.ok(refused && /status 5\d\d.*early/.test(said) && all < sum * 1.3, said)
        return said
      } finally { parts.part = part }
    })
  }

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

  // The last case with photos: they are dated far ahead, to stand first in the library.
  await sized('a photo with the place in EXIF and in XMP, HEIC and JPEG: made smaller it has neither, but its time, and stands upright', async () => {
    line.is(GOOD)
    execFileSync('ssh', [mac, `cat > ${HAND}/placed.swift`], { input: fs.readFileSync(path.join(import.meta.dirname, 'placed.swift')) })
    const there = Number(await on<number>('own', `document.querySelectorAll('.attach-tile[aria-label^=Photo]').length`))
    sh(`cd ${HAND}; xcrun swiftc -O placed.swift -o placed
      /opt/homebrew/bin/ffmpeg -v error -y -f lavfi -i "testsrc2=size=8064x4536:rate=1,noise=alls=${grain}:allf=t:all_seed=77" -frames:v 1 placed.png </dev/null
      for k in heic jpg; do ./placed placed.png placed.$k; xcrun simctl addmedia "$udid" placed.$k >/dev/null; done; sleep 2`)
    const PLACED = '2037:05:04 10:20:30', said = (of: ReturnType<typeof photoSays>) => ({ exifPlace: of.exifPlace, xmpPlace: of.xmpPlace, taken: of.taken })
    for (const kind of ['heic', 'jpg']) {
      const original = photoSays(execFileSync('ssh', [mac, `cat ${HAND}/placed.${kind}`], { maxBuffer: 1 << 28 }))
      assert.deepEqual(said(original), { exifPlace: true, xmpPlace: true, taken: PLACED }, `the ${kind} proves nothing: ${JSON.stringify(original)}`)
    }
    const results: string[] = [], stands = (one: ReturnType<typeof photoSays>) => { const [w, h] = one.sides!.split('x').map(Number) as [number, number]; return (w > h) !== one.turned > 4 ? 'wide' : 'high' }
    let today: string[] = []
    for (const form of [null, PHONE]) {
      const text = `PLACED ${form ? 'SMALLER' : 'TODAY'}`
      await asks(form); await box.write(text); if (!form) await box.relist(there + 2)
      await box.library('Photo', 2)
      at = Date.now(); ups = []; before = line.up()
      await box.send(); await within(text, 60, () => inChat(text)); await once(text)
      const got = await came(text)
      assert.equal(got.length, 2)
      // The library gave the app the file with its places: a JPEG goes as it is.
      if (!form) { assert.ok(got.some((one) => one.exifPlace && one.xmpPlace && one.taken === PLACED), JSON.stringify(got)); today = got.map(stands) }
      else for (const one of got) assert.deepEqual([said(one), one.turned, ['3840x2160', '2160x3840'].includes(one.sides!)], [{ exifPlace: false, xmpPlace: false, taken: PLACED }, 1, true], JSON.stringify(one))
      if (form) assert.deepEqual([got.map(stands), got.some((one) => one.sides === '2160x3840')], [today, true], JSON.stringify(got))
      results.push(`${form ? 'smaller' : 'today'}: ${got.map((one) => `${kb(one.size)} kB, place in EXIF ${one.exifPlace}, in XMP ${one.xmpPlace}, ${one.taken}, ${one.parts.join(' + ')}`).join('; ')}`)
    }
    return results.join(' | ')
  })

  // Over a line that is there already iOS may begin without asking the app about the certificate (Away.swift).
  console.log(`      iOS asked ${all.filter((l) => l.includes('asked') && !l.includes('unasked')).length} times, went unasked ${all.filter((l) => l.includes('unasked')).length} times`)

  await test('nothing of them is left in the app', async () => {
    assert.equal(sh('(find config/away -type f 2>/dev/null || true) | wc -l').trim(), '0')
  })
  sh(`rm -rf ${HAND}`)
}

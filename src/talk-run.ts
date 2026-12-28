// `vocorum talk run`: what the Talk service runs: a hearing, a voice, and the bot. The voice (talk-programs/voice.mjs) is
// a program of its own, on a local port, with a key made for this run. It ends with this one, also when it is killed: it
// watches the input this holds open. The hearing is one too (talk/hearing.ts); in Best it asks the program on the
// graphics card (talk-best.ts), and Light's starts when that one does not, or ends. A second voice program then runs on
// the card (talk-card.ts), and is asked first. While nobody talks, all but the bot goes when its memory is needed (talk/rest.ts).

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import { pathToFileURL } from 'node:url'
import type { HubConfig, HubPaths } from './config.ts'
import { writePid } from './folder-owner.ts'
import { readEnv, WINDOWS } from './platform.ts'
import { BATTERY_MS, falls, memoryRoom, onBattery } from './memory-room.ts'
import { card, startBest, watchCard } from './talk-best.ts'
import { startCardVoice } from './talk-card.ts'
import { settingUp } from './talk-choice.ts'
import { chosenVoice, files, type Speed, strengthOf, talkKilled, talkPaths, talkReadiness, talkSlow } from './talk-setup.ts'
import { aside } from './talk/aside.ts'
import { resample, VOICE_RATE } from './talk/audio.ts'
import { TalkBot } from './talk/bot.ts'
import { cardFirst } from './talk/card-first.ts'
import { openHearing, type Hearing } from './talk/hearing.ts'
import { endProgram, loadFrom, log, NO_TELEMETRY } from './talk/libs.ts'
import { lightVoice, restingVoice, voicePort, type Voice } from './talk/mouth.ts'
import { ownVoice } from './talk/own-voice.ts'
import { rests } from './talk/rest.ts'
import { twoStrengths, type Opens } from './talk/strengths.ts'
import { FIRST_VOICE } from './talk/voices.ts'

const CARD_VOICE_STARTS_MS = 120_000
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const saidBeside = (program: string) => path.join(path.dirname(program), 'talk-version')
/** Which Talk the built program holds (scripts/build.mjs writes it beside it): most updates of Vocorum change nothing of
 *  Talk. Where it is not said, every new program is another Talk. */
export const talkVersion = (program: string) => (fs.existsSync(saidBeside(program)) ? fs.readFileSync(saidBeside(program), 'utf8') : String(fs.statSync(program).mtimeMs))

export async function talkRun(config: HubConfig, paths: HubPaths) {
  const at = talkPaths(paths)
  // As its service names it: where every version has a folder of its own that is the link to the newest, and the folder
  // this one came from is deleted while it goes on.
  const program = process.argv[1]!
  const started = talkVersion(program)
  const built = fs.existsSync(saidBeside(program)) ? pathToFileURL(program) : undefined
  const missing = talkReadiness(paths)
  // Nothing a restart by the service manager would mend.
  if (missing) return log(`talk: ${missing}`)
  const token = readEnv(at.env)['TALK_BOT_TOKEN']!
  const hub = `http://127.0.0.1:${config.port}`
  fs.rmSync(at.ready, { force: true })
  const killed = talkKilled(at)
  if (killed) log(`talk: ${killed}`)
  writePid(at.runs, process.pid)
  // Its task there is the launcher's: by this it is found and ended.
  if (WINDOWS) writePid(at.pid, process.pid)

  let ending = false, ready = false
  let bot: TalkBot | null = null
  const end = async (code: number, why: string) => {
    if (ending) return
    ending = true
    log(`talk: ending (${why})`)
    fs.rmSync(at.ready, { force: true })
    fs.rmSync(at.runs, { force: true })
    await Promise.race([bot?.stop().catch(() => {}), wait(3000)])
    process.exit(code)
  }
  process.on('SIGTERM', () => void end(0, 'stopped'))
  process.on('SIGINT', () => void end(0, 'stopped'))

  // The hub first: with a key it no longer takes there is nothing to do, and a restart would not help.
  for (let told = false; ; await wait(3000)) {
    const response = await fetch(`${hub}/api/v10/users/@me`, { headers: { authorization: `Bot ${token}` }, signal: AbortSignal.timeout(5000) }).catch(() => null)
    if (ending) return
    if (response?.ok) break
    if (response?.status === 401) return end(0, 'the hub does not take its key any more. Set it up again: vocorum talk setup')
    if (!told) log('talk: waiting for the hub')
    told = true
  }

  loadFrom(at.programs)
  // Once: an update brings another one while this one goes on running, which knows only its own.
  const speaks = path.join(at.programs, 'voice.mjs')
  fs.copyFileSync(at.voiceSource, speaks)
  /** `forCard`: what one on the graphics card needs besides (talk-card.ts). */
  const startVoice = async (forCard?: Record<string, string>): Promise<{ voice: Voice; end(): Promise<void> }> => {
    // The bot's key is nothing for the voice.
    const key = crypto.randomBytes(24).toString('hex')
    const voice = spawn(process.execPath, [speaks, forCard ? files(at).voice : aside(files(at).voice, log), files(at).sounds, at.models], { cwd: at.root, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, env: { PATH: process.env['PATH'] ?? '', HOME: at.root, TALK_KEY: key, ...NO_TELEMETRY, ...forCard } })
    let resting = false
    if (!forCard) {
      voice.once('error', (error) => void end(1, `the voice could not be started: ${error.message}`))
      voice.once('exit', (code, signal) => resting || void end(1, `the voice ended by itself (${signal ?? code})`))
    }
    const port = await (forCard ? voicePort(voice, CARD_VOICE_STARTS_MS) : voicePort(voice).catch(() => new Promise<never>(() => {})))
    return { voice: lightVoice({ url: `http://127.0.0.1:${port}`, key }, () => chosenVoice(at) ?? FIRST_VOICE), end: () => ((resting = true), endProgram(voice, () => voice.stdin.end())) }
  }
  const light: Opens = async (ended) => {
    const hearing = await openHearing(at.programs, files(at), (error) => ending || ended(error.message), { program: built })
    return { hearing, end: hearing.end }
  }
  const best: Opens = async (ended, stop) => {
    const its = await startBest(at.best, (why) => ending || ended(why), { stop })
    const hearing = await openHearing(at.programs, files(at), (error) => ending || ended(error.message), { best: its.hears, program: built, stop }).catch(async (error) => {
      await its.stop()
      throw error
    })
    return { hearing, end: () => Promise.all([hearing.end(), its.stop()]) }
  }
  fs.rmSync(at.standIn, { force: true })
  const parts = twoStrengths(best, light, (why) => {
    if (why === null) return fs.rmSync(at.standIn, { force: true })
    log(`talk: Best does not run, and Light stands in: ${why}`)
    fs.writeFileSync(at.standIn, why)
    fs.rmSync(at.speed, { force: true })
  }, (why) => void end(1, `there is no hearing: ${why}`))
  const onProcessor = restingVoice(startVoice)
  void onProcessor.wake()
  const starts = parts.start(strengthOf(at), async (hearing) => {
    // Once after a setup; with this computer's work of the moment it would be another number each time.
    if (ending || fs.existsSync(at.speed)) return null
    const speed = await tryOut(hearing, onProcessor.voice)
    if (!speed) return null
    fs.writeFileSync(at.speed, JSON.stringify(speed))
    // Only its hearing is Best's: a slow voice is as slow in Light.
    return talkSlow({ ...speed, made: 0 })
  }).then(() => onProcessor.wake())
  // Its first start after a setup: there is nothing to talk to before it was tried out.
  const first = !fs.existsSync(at.speed)
  if (first) await starts
  if (ending) return

  const address = process.env['VOCORUM_TALK_VOICE']
  const own = address ? ownVoice(address, onProcessor.voice, () => !!bot?.openRooms.length, () => chosenVoice(at)) : null
  const onCard = strengthOf(at) === 'best' && !own ? cardFirst(() => startCardVoice(at.best, at.programs, card, startVoice), onProcessor.voice) : null
  const cardNow = watchCard(), fallen = falls()
  let power = { battery: false, at: -Infinity }, grewAt = -Infinity
  const rule = rests({
    room: async (used) => {
      // What a part of its own took is nobody else's need. The card's tool says it half a second late.
      if (used || onCard?.loads()) grewAt = performance.now()
      const anew = performance.now() - grewAt < 2_000
      if (performance.now() - power.at > BATTERY_MS) power = { battery: await onBattery(), at: performance.now() }
      const onItsCard = strengthOf(at) === 'best' && !fs.existsSync(at.standIn)
      const there = [await memoryRoom((free) => fallen(free, anew)), onItsCard ? cardNow.room(anew) : 'plenty', power.battery ? 'some' : 'plenty']
      return (['none', 'some'] as const).find((one) => there.includes(one)) ?? 'plenty'
    },
    always: readEnv(at.env)['VOCORUM_TALK_READY'] === 'always',
    inUse: () => ending || !ready || !!bot?.inUse || parts.loads() || settingUp(paths),
    tookMs: parts.tookMs,
    wake: () => Promise.all([onProcessor.wake(), parts.wake().then(() => void onCard?.start())]),
    rest: () => (cardNow.stop(), Promise.all([onProcessor.rest(), parts.rest(), onCard?.rest()])),
  })
  const usual = tls.getCACertificates('default')
  bot = new TalkBot({
    hub,
    token,
    hearing: parts.hearing,
    voice: own?.voice ?? onCard?.voice ?? onProcessor.voice,
    opens: rule.wake,
    beforeJoin: () => {
      own?.wake()
      const file = path.join(paths.root, 'voice-cert.pem')
      if (fs.existsSync(file)) tls.setDefaultCACertificates([...usual, fs.readFileSync(file, 'utf8')])
    },
  })
  // An update of Vocorum restarts the hub, and this connects again: with another Talk in it as that one, which its service
  // starts. With the same one it goes on: a start takes ten seconds, and nobody is heard meanwhile.
  // Where the new version wants other models than are here, this one goes on until setup is run again.
  // systemd, launchd and the launcher of a Windows task each name what they run.
  const managed = process.env['INVOCATION_ID'] || (process.env['XPC_SERVICE_NAME'] ?? process.env['VOCORUM_TASK'])?.endsWith('-talk-preview')
  bot.client.on('shardReady', () => {
    if (managed && talkVersion(program) !== started && !talkReadiness(paths, path.join(path.dirname(program), '../src/talk-programs'))) void end(1, 'Vocorum was updated')
  })
  // Each later one is in the hub at once: what he says while the hearing is on its way is kept (talk/strengths.ts).
  await Promise.all([starts, bot.login()])
  // Best's hearing first: what it leaves of the card decides whether the voice has room there.
  void onCard?.start()
  ready = true
  fs.writeFileSync(at.ready, `${process.pid}\n`)
  log('talk: ready')
}

const SENTENCE = 'I changed the shipping page, so it shows the full price before the last step.'

// It says a sentence while it listens, as in a talk, and then hears that sentence at the pace of speech. Null when there
// was no sentence to hear.
async function tryOut(hearing: Hearing, voice: Voice): Promise<Speed | null> {
  let heard: Array<{ word: string; at: number }> = []
  const ears = hearing({ word: (word) => void heard.push({ word, at: performance.now() }), finished() {}, speaking() {}, over() {} })
  try {
    await wait(1000)
    const began = performance.now()
    const sound = await voice(SENTENCE, AbortSignal.timeout(60_000)).catch((error: Error) => void log('talk: the voice failed:', error.message))
    if (!sound) return null
    const made = (performance.now() - began) / 1000
    const sounds = sound.length / VOICE_RATE
    const piece = resample(sound, VOICE_RATE, 16_000)
    heard = []
    const from = performance.now()
    let sent = 0
    const until = from + sounds * 1000
    while (performance.now() < until + 6000) {
      const due = Math.min(piece.length, Math.floor((performance.now() - from) * 16))
      if (due > sent) ears.push(piece.subarray(sent, (sent = due)))
      if (sent === piece.length && heard.at(-1)?.word.startsWith('step')) break
      await wait(20)
    }
    const words = new Set(SENTENCE.toLowerCase().match(/[a-z]+/g))
    const right = new Set(heard.map(({ word }) => word.toLowerCase().replace(/[^a-z]/g, '')).filter((word) => words.has(word))).size
    return { made, sounds, behind: right < words.size / 2 ? null : Math.max(0, heard.at(-1)!.at - until) / 1000 }
  } finally {
    ears.close()
  }
}

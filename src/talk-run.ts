// `vocorum talk run`: what the Talk service runs: a hearing, a voice, and the bot. The voice (talk-programs/voice.mjs) is
// a program of its own, on a local port, with a key made for this run. It ends with this one, also when it is killed: it
// watches the input this holds open. In Light the hearing is loaded here; in Best it is the program on the graphics card
// (talk-best.ts), and Light's starts when that one does not, or ends. A second voice program then runs on the card
// (talk-card.ts), and is asked first.

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import type { HubConfig, HubPaths } from './config.ts'
import { writePid } from './folder-owner.ts'
import { readEnv } from './platform.ts'
import { card, startBest } from './talk-best.ts'
import { CARD_VOICE_BYTES, CARD_VOICE_MB, fetchCardVoice, hasCardVoice, readyCardVoice } from './talk-card.ts'
import { chosenVoice, fetchFile, files, type Speed, strengthOf, talkKilled, talkPaths, talkReadiness, talkSlow } from './talk-setup.ts'
import { resample, VOICE_RATE } from './talk/audio.ts'
import { TalkBot } from './talk/bot.ts'
import { cardFirst } from './talk/card-first.ts'
import { openHearing, type Hearing } from './talk/hearing.ts'
import { loadFrom, log, NO_TELEMETRY } from './talk/libs.ts'
import { lightVoice, type Voice } from './talk/mouth.ts'
import { ownVoice } from './talk/own-voice.ts'
import { twoStrengths, type Strength } from './talk/strengths.ts'
import { FIRST_VOICE } from './talk/voices.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function talkRun(config: HubConfig, paths: HubPaths) {
  const at = talkPaths(paths)
  const missing = talkReadiness(paths)
  // Nothing a restart by the service manager would mend.
  if (missing) return log(`talk: ${missing}`)
  const token = readEnv(at.env)['TALK_BOT_TOKEN']!
  const hub = `http://127.0.0.1:${config.port}`
  fs.rmSync(at.ready, { force: true })
  const killed = talkKilled(at)
  if (killed) log(`talk: ${killed}`)
  writePid(at.runs, process.pid)

  let ending = false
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
  /** `forCard`: what one on the graphics card needs besides (talk-card.ts). */
  const startVoice = async (forCard?: Record<string, string>): Promise<{ voice: Voice; end(): void }> => {
    // The bot's key is nothing for the voice.
    const key = crypto.randomBytes(24).toString('hex')
    const program = path.join(at.programs, 'voice.mjs')
    fs.copyFileSync(at.voiceSource, program)
    const voice = spawn(process.execPath, [program, files(at).voice, files(at).sounds, at.models], { cwd: at.root, stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env['PATH'] ?? '', HOME: at.root, TALK_KEY: key, ...NO_TELEMETRY, ...forCard } })
    const port = await new Promise<number>((resolve, reject) => {
      const over = (why: string) => (forCard ? reject(new Error(why)) : void end(1, why))
      voice.once('error', (error) => over(`the voice could not be started: ${error.message}`))
      voice.once('exit', (code, signal) => over(`the voice ended by itself (${signal ?? code})`))
      let said = ''
      voice.stdout.on('data', (chunk) => {
        const line = /^\{"port":(\d+)\}$/m.exec((said += String(chunk)))
        if (line) resolve(Number(line[1]))
      })
    })
    return { voice: lightVoice({ url: `http://127.0.0.1:${port}`, key }, () => chosenVoice(at) ?? FIRST_VOICE), end: () => void voice.kill('SIGKILL') }
  }
  const startCardVoice = async () => {
    if (!hasCardVoice(at.best)) {
      log(`talk: getting what the voice needs to run on the graphics card (${(CARD_VOICE_BYTES / 1e9).toFixed(1)} GB)`)
      await fetchCardVoice(at.best, fetchFile)
    }
    const found = await card()
    if (!found) throw new Error('there is none, or its driver is missing')
    if (found.freeMb < CARD_VOICE_MB) throw new Error(`other programs leave ${found.freeMb} MB of its memory`)
    return startVoice(readyCardVoice(at.best, at.programs))
  }
  const light = async (): Promise<Strength> => ({ hearing: await openHearing(at.programs, files(at), (error) => void end(1, `the hearing ended by itself (${error.message})`)), end() {} })
  const best = async (): Promise<Strength> => {
    const program = await startBest(at.best, (why) => void parts.standIn(why))
    const ears = await openHearing(at.programs, files(at), (error) => void parts.standIn(error.message), { best: program.hears }).catch((error) => {
      program.stop()
      throw error
    })
    return { hearing: ears, end: () => (ears.end(), program.stop()) }
  }
  fs.rmSync(at.standIn, { force: true })
  const parts = twoStrengths(best, light, (why) => {
    log(`talk: Best does not run, and Light stands in: ${why}`)
    fs.writeFileSync(at.standIn, why)
    fs.rmSync(at.speed, { force: true })
  })
  const starts = startVoice()
  await parts.start(strengthOf(at), async (hearing) => {
    // Once after a setup; with this computer's work of the moment it would be another number each time.
    if (ending || fs.existsSync(at.speed)) return null
    const speed = await tryOut(hearing, (await starts).voice)
    if (!speed) return null
    fs.writeFileSync(at.speed, JSON.stringify(speed))
    // Only its hearing is Best's: a slow voice is as slow in Light.
    return talkSlow({ ...speed, made: 0 })
  })
  const { voice: onProcessor } = await starts
  if (ending) return

  const address = process.env['VOCORUM_TALK_VOICE']
  const own = address ? ownVoice(address, onProcessor, () => !!bot?.openRooms.length, () => chosenVoice(at)) : null
  const onCard = strengthOf(at) === 'best' && !own ? cardFirst(startCardVoice, onProcessor) : null
  void onCard?.start()
  const usual = tls.getCACertificates('default')
  bot = new TalkBot({
    hub,
    token,
    hearing: parts.hearing,
    voice: own?.voice ?? onCard?.voice ?? onProcessor,
    beforeJoin: () => {
      own?.wake()
      const file = path.join(paths.root, 'voice-cert.pem')
      if (fs.existsSync(file)) tls.setDefaultCACertificates([...usual, fs.readFileSync(file, 'utf8')])
    },
  })
  await bot.login()
  // An update of Vocorum restarts the hub, and this connects again: as the new version, which its service starts.
  // Where the new version wants other models than are here, this one goes on until setup is run again.
  const version = () => fs.statSync(process.argv[1]!).mtimeMs
  const started = version()
  // systemd and launchd each name what they run.
  const managed = process.env['INVOCATION_ID'] || process.env['XPC_SERVICE_NAME']?.endsWith('-talk-preview')
  bot.client.on('shardReady', () => {
    if (managed && version() !== started && !talkReadiness(paths)) void end(1, 'Vocorum was updated')
  })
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

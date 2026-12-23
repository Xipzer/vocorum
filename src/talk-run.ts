// `vocorum talk run`: what the Talk service runs. It loads the hearing, starts the voice
// (talk-programs/voice.mjs: a program of its own, on a local port, with a key made for this run) and then
// the bot. The voice ends with it, also when it is killed: it watches the input this holds open.

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import type { HubConfig, HubPaths } from './config.ts'
import { writePid } from './folder-owner.ts'
import { readEnv } from './platform.ts'
import { files, type Speed, talkKilled, talkPaths, talkReadiness } from './talk-setup.ts'
import { VOICE_RATE } from './talk/audio.ts'
import { TalkBot } from './talk/bot.ts'
import { openHearing, type Hearing } from './talk/hearing.ts'
import { loadFrom, log } from './talk/libs.ts'
import type { Voice } from './talk/mouth.ts'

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

  // The bot's key is nothing for the voice.
  const voiceKey = crypto.randomBytes(24).toString('hex')
  const program = path.join(at.programs, 'voice.mjs')
  fs.copyFileSync(at.voiceSource, program)
  const voice = spawn(process.execPath, [program, files(at).voice, files(at).sounds, files(at).style], { cwd: at.root, stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env['PATH'] ?? '', HOME: at.root, TALK_KEY: voiceKey } })
  voice.once('error', (error) => void end(1, `the voice could not be started: ${error.message}`))
  voice.once('exit', (code) => void end(1, `the voice ended by itself (${code})`))
  const voicePort = new Promise<number>((resolve) => {
    let said = ''
    voice.stdout.on('data', (chunk) => {
      const line = /^\{"port":(\d+)\}$/m.exec((said += String(chunk)))
      if (line) resolve(Number(line[1]))
    })
  })
  loadFrom(at.programs)
  const [hearing, port] = await Promise.all([openHearing(at.programs, files(at), (error) => void end(1, `the hearing ended by itself (${error.message})`)), voicePort])
  if (ending) return

  if (!fs.existsSync(at.speed)) {
    const speed = await measure(hearing, { url: `http://127.0.0.1:${port}`, key: voiceKey }).catch(() => null)
    if (speed) fs.writeFileSync(at.speed, JSON.stringify(speed))
    if (ending) return
  }

  const usual = tls.getCACertificates('default')
  bot = new TalkBot({
    hub,
    token,
    hearing,
    voice: { url: `http://127.0.0.1:${port}`, key: voiceKey },
    beforeJoin: () => {
      const file = path.join(paths.root, 'voice-cert.pem')
      if (fs.existsSync(file)) tls.setDefaultCACertificates([...usual, fs.readFileSync(file, 'utf8')])
    },
  })
  await bot.login()
  // An update of Vocorum restarts the hub, and this connects again: as the new version, which its service starts.
  // Where the new version wants other models than are here, this one goes on until setup is run again.
  const version = () => fs.statSync(process.argv[1]!).mtimeMs
  const started = version()
  bot.client.on('shardReady', () => {
    if (process.env['INVOCATION_ID'] && version() !== started && !talkReadiness(paths)) void end(1, 'Vocorum was updated')
  })
  fs.writeFileSync(at.ready, `${process.pid}\n`)
  log('talk: ready')
}

// As in a talk: it listens all the while.
async function measure(hearing: Hearing, voice: Voice): Promise<Speed> {
  const ears = hearing({ word() {}, finished() {}, speaking() {} })
  try {
    await wait(1000)
    const began = performance.now()
    const response = await fetch(`${voice.url}/speak`, {
      method: 'POST',
      headers: { authorization: `Bearer ${voice.key}` },
      body: JSON.stringify({ text: 'I changed the shipping page, so it shows the full price before the last step.' }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`the voice answered ${response.status}`)
    const sound = await response.arrayBuffer()
    return { made: (performance.now() - began) / 1000, sounds: sound.byteLength / 4 / VOICE_RATE }
  } finally {
    ears.close()
  }
}

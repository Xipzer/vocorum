// What is possible on this hub beside the agent that answers (web/src/Extras.tsx): each on, or one press with its
// size, and one press for all of it. What the person has already does its part: a plan that listens writes voice
// notes out, and so does a speech server of his own. Alerts are the device's own and not here.

import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { loadConfig, type HubPaths } from './config.ts'
import { agentOfThisComputer } from './connect-machine.ts'
import { getFfmpeg, soundNow, type Sound } from './ffmpeg.ts'
import type { Hub } from './hub.ts'
import { ago } from './gets.ts'
import { WAITS } from './goes-on.ts'
import { readChoice, readState } from './night-copy.ts'
import { notWanted, wants } from './not-wanted.ts'
import { readEnv } from './platform.ts'
import type { PlanAccount } from './plan-usage.ts'
import { chooseTalk, talkChoice, type TalkSetupState } from './talk-choice.ts'
import { modeOf, type UpdateMode } from './updates.ts'
import type { VoiceNotesHere } from './voice-notes.ts'

export const EXTRAS_FEATURE = 'extras'
export type Extra = { id: 'talk' | 'voice-notes' | 'usage' | 'backup' | 'updates'; state: 'on' | 'loading' | 'waiting' | 'off' | 'failed'; line: string; /** Still to be fetched. */ gb?: number; /** Only what reads the recordings is missing (ffmpeg.ts). */ sound?: true; /** Not on this computer, and why. An older page draws it as one that waits. */ never?: true; percent?: number }

const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
// Only the room for it is missing, which can come.
const NO_ROOM = /GB are free\.$/
const getting = (percent = 0) => `Getting it ready, ${percent}%`

// The whole of it, with what somebody could do in a terminal, stands in Setup and health, Talk.
const tooWeak = (why: string) => (
  /processor/.test(why) ? 'Not on this computer: its processor is too old. A newer one can.'
    : /GB in all/.test(why) ? 'Not on this computer: it has too little memory. A bigger one can.'
      : /macOS 14/.test(why) ? 'Not on this Mac yet: it needs macOS 14 or later.'
        : /Linux/.test(why) && !/preview/.test(why) ? 'Not on this computer yet: its Linux is too old.'
          : 'Not on this computer.')

/** Null where the person set his own up. */
export function talkExtra(now: TalkSetupState): Extra | null {
  const best = now.options.find((o) => o.recommended && o.off === null) ?? now.options.find((o) => o.off === null)
  if (now.by_hand) return null
  if (now.waits) return { id: 'talk', state: 'waiting', line: WAITS[now.waits], percent: now.percent ?? 0 }
  if (!best && now.state === 'none') {
    const room = now.options.find((o) => o.id === 'light')?.off
    return room && NO_ROOM.test(room) ? { id: 'talk', state: 'waiting', line: room } : { id: 'talk', state: 'waiting', line: tooWeak(room ?? ''), never: true }
  }
  const line = 'Speak to a thread, and hear its answers'
  if (now.state === 'loading') return { id: 'talk', state: 'loading', line: getting(now.percent), percent: now.percent ?? 0 }
  if (now.state === 'failed') return { id: 'talk', state: 'failed', line: now.why ?? 'It did not work.' }
  return { id: 'talk', state: now.state === 'on' ? 'on' : 'off', line, ...(now.state === 'none' && best!.download_gb > 0 && { gb: best!.download_gb }) }
}

/** `env`: what the agent on this computer starts with. Null: somebody set that one up by hand, and knows. `sound`: whether
 *  what phones record can be read here (ffmpeg.ts). */
export function voiceExtra(here: VoiceNotesHere, plans: PlanAccount[], env: Record<string, string> | null, sound: Sound): Extra | null {
  const missing = sound.there ? 0 : (sound.bytes ?? 0) / 1e9
  const on = (line: string): Extra => {
    if (sound.there || sound.bytes === null) return { id: 'voice-notes', state: 'on', line }
    if (sound.now?.waits) return { id: 'voice-notes', state: 'waiting', line: WAITS[sound.now.waits], percent: sound.now.percent, sound: true }
    if (sound.now?.failed) return { id: 'voice-notes', state: 'failed', line: sound.now.failed, gb: missing, sound: true }
    if (sound.now) return { id: 'voice-notes', state: 'loading', line: getting(sound.now.percent), percent: sound.now.percent, sound: true }
    return { id: 'voice-notes', state: 'off', line: here.off === null ? 'To hear all that phones record' : 'To hear all that phones record. This computer cannot write them out.', gb: missing, sound: true }
  }
  if (env?.['KIMAKI_WHISPER_URL']) return on('Your own speech server writes them out')
  if (plans.some((p) => p.provider === 'ChatGPT' && p.kind === 'plan' && p.status !== 'login' && p.status !== 'credit')) return on('Your ChatGPT plan writes them out')
  if (env?.['OPENAI_API_KEY'] || env?.['GEMINI_API_KEY']) return on(`Your ${env['OPENAI_API_KEY'] ? 'OpenAI' : 'Gemini'} key writes them out`)
  if (here.state === 'on') return on('This computer writes them out')
  if (here.state === 'loading') return { id: 'voice-notes', state: 'loading', line: getting(here.percent), percent: here.percent ?? 0 }
  if (here.waits) return { id: 'voice-notes', state: 'waiting', line: WAITS[here.waits], percent: here.percent ?? 0 }
  if (here.off !== null && env && NO_ROOM.test(here.off)) return { id: 'voice-notes', state: 'waiting', line: here.off }
  if (here.off !== null || !env) return missing ? on('') : null
  return { id: 'voice-notes', state: here.state === 'failed' ? 'failed' : 'off', line: here.state === 'failed' ? here.why! : 'Written out on the hub’s computer', ...(here.download_gb > 0 && { gb: here.download_gb + missing }) }
}

/** It comes by itself with a sign-in. */
export function usageExtra(plans: PlanAccount[]): Extra {
  const names = [...new Set(plans.filter((p) => p.kind === 'plan').map((p) => p.provider))]
  return names.length ? { id: 'usage', state: 'on', line: `What is left of ${and(names)}` } : { id: 'usage', state: 'off', line: 'What is left of your AI plans' }
}

/** Null where he turned it off: Setup and health says that already. */
export function backupExtra(paths: Pick<HubPaths, 'root'>): Extra | null {
  if (readChoice(paths).off) return null
  const at = readState(paths).here?.at
  return { id: 'backup', state: 'on', line: at ? `Every night, the last one ${ago(at)}` : 'Every night, the first one tonight' }
}

/** Null for `off`: chosen, and not to be raised. */
export function updatesExtra(mode: UpdateMode): Extra | null {
  return mode === 'off' ? null : { id: 'updates', state: mode === 'auto' ? 'on' : 'off', line: 'By themselves, while no agent works' }
}

/** The agent on this computer and what it starts with. Null: somebody set that one up by hand. */
async function itsAgent(paths: HubPaths): Promise<{ machine: string | null; env: Record<string, string> } | null> {
  const machine = await agentOfThisComputer(paths).catch(() => undefined)
  if (machine === undefined) return null
  const file = machine && path.join(paths.root, `${machine}.env`)
  return { machine, env: file && fs.existsSync(file) ? readEnv(file) : {} }
}

export async function extras(hub: Hub): Promise<Extra[]> {
  const { paths } = hub.options
  const [talk, { accounts }, agent, sound] = await Promise.all([talkChoice(paths, hub.store), hub.planUsage.read(), itsAgent(paths), soundNow(paths)])
  // A plan writes out what is said to the agent that is signed in to it.
  const its = agent?.machine ? accounts.filter((a) => a.machines.includes(agent.machine!)) : accounts
  const refused = notWanted(paths)
  return [talkExtra(talk), voiceExtra(hub.voiceNotes.state(), its, agent?.env ?? null, sound), usageExtra(accounts), backupExtra(paths), updatesExtra(modeOf(loadConfig(paths)))]
    .filter((row) => row !== null && !(row.state !== 'on' && row.state !== 'loading' && refused.has(row.id))) as Extra[]
}

/** Turns on what was named and is not on. One that cannot is said, and the others are still begun. */
export async function turnOn(hub: Hub, ids: unknown): Promise<Extra[]> {
  if (!Array.isArray(ids)) throw new HttpError(400, 'ids: what to turn on')
  const { paths } = hub.options, failed: string[] = []
  for (const row of await extras(hub)) {
    if (!ids.includes(row.id) || row.state === 'on' || row.state === 'loading' || row.state === 'waiting') continue
    await (async () => {
      if (row.id === 'talk') {
        const { options, strength } = await talkChoice(paths, hub.store)
        await chooseTalk(paths, hub.store, strength ?? (options.find((o) => o.recommended && o.off === null) ?? options.find((o) => o.off === null))!.id)
      } else if (row.sound) getFfmpeg(paths)
      else if (row.id === 'voice-notes') await hub.voiceNotes.choose(true)
      else if (row.id === 'updates') hub.updates.choose('auto')
      else return
      wants(paths, row.id, true)
    })().catch((error: Error) => { failed.push(error.message) })
  }
  if (failed.length) throw new HttpError(409, failed.join(' '))
  return extras(hub)
}

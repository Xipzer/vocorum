// The model a new thread starts on, picked above the box before its first message. In a
// project channel each message starts a session; its bot's /model autocomplete lists the models, the
// channel's own first. A changed choice belongs to that channel's draft for this viewer (kept across
// reloads like the draft text) and goes with the message, which begins the thread on it (`start`,
// busy-contract.ts). To a bot from before that it goes as /new-session's model and variant, when its
// /new-session takes them. Never a message first and a switch after: the session would already
// have started on the channel's model.

import { useEffect, useSyncExternalStore } from 'react'
import { api, botAnswered, type Channel } from './api.ts'
import { inputOwner } from './input-owner.ts'
import { agentIn, store, useAgentOnline } from './store.ts'
import { takesStart, type Start } from './busy-contract.ts'
import { isChoice, parseChoice, type ModelChoice } from './models.ts'

export type NewThreadChoice = Start

const has = (channelId: string, command: string, option: string) =>
  store.commandsFor(channelId).some((c) => c.name === command && c.options?.some((o) => o.name === option))

/** A channel where a message starts a session whose bot names its models: not a thread, a DM or a voice room. */
export function startsThreads(channel: Channel | null | undefined): boolean {
  return channel?.type === 0 && has(channel.id, 'model', 'model')
}

/** A message here can name the model its thread begins on. */
export const startsOnPicked = (channelId: string) => {
  const machine = agentIn(store.data.state, store.channel(channelId))
  return takesStart(store.data.machines.find((m) => m.name === machine))
}
/** The bot's /new-session takes a model for that session only. */
const commandTakesModel = (channelId: string) => has(channelId, 'new-session', 'model')
export const takesModel = (channelId: string) => startsOnPicked(channelId) || commandTakesModel(channelId)

// --- The choice, per viewer and channel, in localStorage like the draft text.

const listeners = new Set<() => void>()
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const keyOf = (channelId: string) => {
  const state = store.data.state
  return state ? `new-thread-model:${inputOwner(state)}:${channelId}` : null
}

function read(channelId: string): NewThreadChoice | null {
  const key = keyOf(channelId)
  if (!key) return null
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved && typeof saved.model === 'string' && /^[\w.:-]+\/[\w.:/-]+$/.test(saved.model)) {
      return { model: saved.model, ...(typeof saved.variant === 'string' && saved.variant !== 'none' && { variant: saved.variant }), ...(typeof saved.name === 'string' && { name: saved.name.slice(0, 120) }) }
    }
  } catch { /* Optional, like any kept draft. */ }
  return null
}

let cache = new Map<string, NewThreadChoice | null>()
store.onViewerChange(() => { cache = new Map(); for (const l of listeners) l() })

export function choiceFor(channelId: string): NewThreadChoice | null {
  if (!cache.has(channelId)) cache.set(channelId, read(channelId))
  return cache.get(channelId)!
}

/** Set (or with null, drop) the channel's choice for the next thread. */
export function setChoice(channelId: string, choice: NewThreadChoice | null) {
  const key = keyOf(channelId)
  if (!key) return
  try {
    if (choice) localStorage.setItem(key, JSON.stringify(choice))
    else localStorage.removeItem(key)
  } catch { /* unavailable: it lasts this page */ }
  cache.set(channelId, choice)
  for (const l of listeners) l()
}

/** A message that named it came back to the box, or never left it: the model too, unless another was picked since. */
export function giveBack(channelId: string, start: NewThreadChoice | undefined) {
  if (start && !choiceFor(channelId)) setChoice(channelId, start)
}

export function useChoice(channelId: string): NewThreadChoice | null {
  return useSyncExternalStore(subscribe, () => choiceFor(channelId))
}

// --- The channel's model: the bot puts the model in use first in its list, unmarked. What it said last is
// kept on the device, for the row to open on while the bot is asked, or while it is away.

const said = new Map<string, ModelChoice | null>()
const saidKey = (channelId: string) => {
  const state = store.data.state
  return state ? `channel-model:${inputOwner(state)}:${channelId}` : null
}
function hear(channelId: string, model: ModelChoice | null) {
  said.set(channelId, model)
  const key = saidKey(channelId)
  if (key && model) try { localStorage.setItem(key, JSON.stringify(model)) } catch { /* Only a head start. */ }
  for (const l of listeners) l()
}
function heard(channelId: string): ModelChoice | null | undefined {
  const key = saidKey(channelId)
  if (key && !said.has(channelId)) try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) || 'null')
    if (isChoice(saved)) said.set(channelId, saved)
  } catch { /* Only a head start. */ }
  return said.get(channelId)
}

const defaults = new Map<string, Promise<ModelChoice | null>>()
store.onViewerChange(() => { defaults.clear(); said.clear() })

/** The model a new thread in this channel starts on with nothing picked: the bot's first choice. */
function channelModel(channelId: string): Promise<ModelChoice | null> {
  const key = `${store.data.viewerVersion ?? 0}:${store.data.accessVersion ?? 0}:${channelId}`
  const hit = defaults.get(key)
  if (hit) return hit
  const load = api.autocomplete(channelId, 'model', [{ name: 'model', type: 3, value: '' }], 'model')
    .then((r) => {
      // No answer is not "it has none": whoever asks next, asks the bot again.
      if (r.unanswered) throw new Error('The bot did not answer.')
      const first = r.choices.find((c) => /^[\w.:-]+\/[\w.:/-]+$/.test(String(c.value)))
      return first ? parseChoice(first) : null
    })
  // Asked at once from two places it is one question; at the next opening it is asked again.
  defaults.set(key, load)
  const over = () => { if (defaults.get(key) === load) defaults.delete(key) }
  load.then(over, over)
  return load
}

/** The channel's model as last heard, asked for afresh here and when a bot that was away is back; undefined while
 *  the first answer is awaited, null with none to come (its machine is off). */
export function useChannelModel(channelId: string): ModelChoice | null | undefined {
  const online = useAgentOnline(channelId)
  useEffect(() => {
    let live = true
    channelModel(channelId).then((m) => { if (live) hear(channelId, m) }, () => { if (live && !heard(channelId)) hear(channelId, null) })
    return () => { live = false }
  }, [channelId, online])
  const known = useSyncExternalStore(subscribe, () => heard(channelId))
  return known === undefined && online === false ? null : known
}

/** The message names an agent (`/x-agent`): its agent's model comes before the channel's. */
export const namesAgent = (text: string) => /(^|\s)\/[\w-]+-agent\b/.test(text)

/** Start the thread with the picked model where the bot takes none beside a message: /new-session prompt, model and variant. */
export async function startWith(channelId: string, prompt: string, choice: NewThreadChoice) {
  const options = [
    { name: 'prompt', type: 3, value: prompt },
    { name: 'model', type: 3, value: choice.model },
    { name: 'variant', type: 3, value: choice.variant ?? 'none' },
  ]
  return api.command(channelId, 'new-session', options)
}

/** Make the picked model the channel's own (its /model, scope channel). Never the default action. */
export async function makeChannelDefault(channelId: string, choice: NewThreadChoice) {
  await botAnswered(api.command(channelId, 'model', [
    { name: 'model', type: 3, value: choice.model },
    { name: 'variant', type: 3, value: choice.variant ?? 'none' },
    { name: 'scope', type: 3, value: 'channel' },
  ]))
  defaults.clear()
  hear(channelId, parseChoice({ value: choice.model, name: choice.name ?? choice.model }))
}

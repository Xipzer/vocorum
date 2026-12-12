// Changing a thread's model from the app: the bot's own /model (Kimaki), with its options
// (model, variant, scope) when the bot has them, so the menu, the chip and a bulk change all go
// through the one switch the bot already has. The lists come from the same command's autocomplete.

import { api, type Channel } from './api.ts'
import { store } from './store.ts'

export type ModelChoice = { value: string; name: string; maker: string; id: string; provider: string }
export type Level = { value: string; name: string }

const TTL = 5 * 60_000
const lists = new Map<string, { at: number; list: Promise<ModelChoice[]> }>()

/** The bot answering /model in this thread takes a model by name (no menu). */
export function switchesDirect(threadId: string) {
  return store.commandsFor(threadId).some((c) => c.name === 'model' && c.options?.some((o) => o.name === 'model'))
}

// One list per project channel: a thread's bot answers for its project's folder.
const keyOf = (threadId: string) => {
  const thread = store.data.state?.threads.find((t: Channel) => t.id === threadId)
  return thread?.parent_id ?? threadId
}

function parse(choice: { name: string; value: string | number }): ModelChoice {
  const value = String(choice.value)
  const slash = value.indexOf('/')
  const [maker, ...rest] = choice.name.split(' · ')
  return { value, name: rest.length ? rest.join(' · ') : choice.name, maker: rest.length ? maker! : '', provider: value.slice(0, slash), id: value.slice(slash + 1) }
}

/** The models the thread's bot can switch to, the one in use first. Cached a few minutes. */
export function modelsFor(threadId: string): Promise<ModelChoice[]> {
  const key = keyOf(threadId)
  const hit = lists.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.list
  const list = api.autocomplete(threadId, 'model', [{ name: 'model', type: 3, value: '' }], 'model').then((r) => r.choices.map(parse))
  lists.set(key, { at: Date.now(), list })
  list.catch(() => lists.delete(key))
  return list
}

/** The thinking levels of `model` (providerID/modelID), "None (default)" first. */
export async function levelsFor(threadId: string, model: string): Promise<Level[]> {
  const r = await api.autocomplete(threadId, 'model', [{ name: 'model', type: 3, value: model }, { name: 'variant', type: 3, value: '' }], 'variant')
  return r.choices.map((c) => ({ value: String(c.value), name: c.name }))
}

/** Models every given thread's bot offers, in the first one's order. */
export async function commonModels(threadIds: string[]): Promise<ModelChoice[]> {
  const keys = new Map<string, string>()
  for (const id of threadIds) if (!keys.has(keyOf(id))) keys.set(keyOf(id), id)
  const all = await Promise.all([...keys.values()].map(modelsFor))
  const [first = [], ...rest] = all
  return first.filter((m) => rest.every((list) => list.some((o) => o.value === m.value)))
}

export type Change = { model?: string; variant?: string }

/** Switch one thread's session: model and/or level, from its next step. */
export async function switchModel(threadId: string, change: Change) {
  const options = [
    ...(change.model ? [{ name: 'model', type: 3, value: change.model }] : []),
    ...(change.variant ? [{ name: 'variant', type: 3, value: change.variant }] : []),
    { name: 'scope', type: 3, value: 'session' },
  ]
  const result = await api.command(threadId, 'model', options)
  // The bot answers with its receipt; a refusal is its own reply in the thread.
  if (result && !result.acknowledged) throw new Error('The bot did not answer.')
}

export type Outcome = { id: string; ok: boolean; error?: string }

/** The same change for many threads, a few at a time; each one's outcome. */
export async function switchMany(threadIds: string[], change: Change, progress?: (done: number) => void): Promise<Outcome[]> {
  const out: Outcome[] = []
  let next = 0
  const worker = async () => {
    while (next < threadIds.length) {
      const id = threadIds[next++]!
      try {
        await switchModel(id, change)
        out.push({ id, ok: true })
      } catch (e) {
        out.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) })
      }
      progress?.(out.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, threadIds.length) }, worker))
  return threadIds.map((id) => out.find((o) => o.id === id)!)
}

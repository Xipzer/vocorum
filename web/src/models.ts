// Changing a thread's model from the app: the bot's own /model (Kimaki), with its options
// (model, variant, scope) when the bot has them, so the menu, the chip and a bulk change all go
// through the one switch the bot already has. The lists come from the same command's autocomplete.

import { type Called, found } from '../../src/finder.ts'
import { api, ApiError, botAnswered, type Channel, type ThreadModel } from './api.ts'
import { grantOf, machineOf, store } from './store.ts'
import { inputOwner } from './input-owner.ts'
import { accessName, frequent, orderModels, type Offer } from './model-order.ts'
import { failureText } from './failure.ts'

export type ModelChoice = Offer & { value: string; maker: string; id: string; provider: string }
export type Level = { value: string; name: string }

// When the receipt is private the public switch only names the model. Never
// send a reasoning change to a guessed provider if that name is ambiguous.
export function inUse(list: ModelChoice[], model?: ThreadModel) {
  if (!model) return null
  const exact = list.filter(m => m.id === model.id && (!model.provider || model.provider === m.provider))
  if (exact.length || model.provider || !model.name) return exact.length === 1 ? exact[0]! : null
  const named = list.filter(m => m.name === model.name)
  return named.length === 1 ? named[0]! : null
}

// A completed page cannot vouch for today's route, even in the same project.
// Share concurrent reads only, never a previous menu's access labels.
const lists = new Map<string, Promise<ModelChoice[]>>()
// The last list each project's bot gave this viewer, kept on the device, for a Model sheet to open on
// while the next one comes (after a reload too). It is only shown: a pick from it waits for the new
// list to vouch for the model (ModelMenus.tsx).
const known = new Map<string, ModelChoice[]>()
// Only the latest open may replace this project's preview. A saved preview
// never confirms discovery after a reload, an access refresh or a route change.
// `next`: the open that took this one's place.
type MenuRead = { route: string; first?: string; at: number; request?: AbortController; read?: Promise<ModelChoice[]>; next?: MenuRead }
const menus = new Map<string, MenuRead>()
store.onViewerChange(() => {
  for (const menu of menus.values()) menu.request?.abort()
  lists.clear()
  known.clear()
  menus.clear()
})
const listKey = (threadId: string) => {
  const state = store.data.state
  return state ? `model-list:${inputOwner(state)}:${keyOf(threadId)}` : null
}
export const isChoice = (m: unknown): m is ModelChoice => {
  const c = m as Partial<ModelChoice> | null
  return typeof c === 'object' && c !== null && [c.value, c.name, c.provider, c.id].every((v) => typeof v === 'string')
}
export function knownModels(threadId: string): ModelChoice[] | undefined {
  const key = listKey(threadId)
  if (!key) return
  if (!known.has(key)) try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) || 'null')
    if (Array.isArray(saved) && saved.length && saved.every(isChoice)) known.set(key, saved)
  } catch { /* Only a head start. */ }
  return known.get(key)
}
function keep(threadId: string, list: ModelChoice[]) {
  const key = listKey(threadId)
  if (!key || !list.length) return list
  known.set(key, list)
  try { localStorage.setItem(key, JSON.stringify(list)) } catch { /* Only a head start. */ }
  return list
}

// Only this viewer's explicit picks. A bulk switch counts once, and automatic
// switches, initial settings and reasoning-only changes never count.
function history() {
  const state = store.data.state
  const key = state && `model-picks:${inputOwner(state)}`
  let items: string[] = []
  if (key) try {
    const saved = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(saved)) items = saved.slice(0, 32).filter(v => typeof v === 'string')
  } catch { /* Optional preferences. */ }
  return { key, items }
}

export function notePick(value: string) {
  const { key, items } = history()
  if (key && value.includes('/')) try { localStorage.setItem(key, JSON.stringify([value, ...items.slice(0, 31)])) } catch { /* unavailable */ }
}

export function modelSuggestions(choices: Offer[], query: string) {
  const top = query.trim() ? [] : frequent(history().items)
  return orderModels(choices, top).map(m => ({ ...m, hint: [top.includes(String(m.value)) && 'Frequent', accessName(m)].filter(Boolean).join(' · ') }))
}

export function modelHistory(list: ModelChoice[]) {
  const offered = new Map(list.map(m => [m.value, m]))
  const picks = history().items.filter(value => offered.has(value))
  return {
    recent: [...new Set(picks)].slice(0, 5).map(value => offered.get(value)!),
    frequent: frequent(picks).map(value => offered.get(value)!),
  }
}

export function modelCategories(list: ModelChoice[], provider?: string) {
  const groups = new Map<string, ModelChoice[]>()
  for (const m of list) {
    const rows = groups.get(m.provider) ?? []
    rows.push(m)
    groups.set(m.provider, rows)
  }
  const { recent, frequent } = modelHistory(list)
  const providers = [...groups].sort(([a], [b]) => Number(b === provider) - Number(a === provider) || a.localeCompare(b))
  const categories: { label: string; rows: ModelChoice[]; icon?: 'clock' | 'star' }[] = []
  if (recent.length) categories.push({ label: 'Recently Used', rows: recent, icon: 'clock' })
  if (frequent.length) categories.push({ label: 'Frequently Used', rows: frequent, icon: 'star' })
  for (const [id, rows] of providers) {
    const maker = rows[0]!.maker || id
    const shared = providers.some(([other, choices]) => other !== id && (choices[0]!.maker || other) === maker)
    categories.push({ label: shared ? `${maker} (${id})` : maker, rows })
  }
  return categories
}

// The providers the thread's bot has, when it can name them (":providers:", one "id/" each);
// null from an older bot, which answers that as a search that finds nothing.
async function providersFor(threadId: string, signal?: AbortSignal): Promise<string[] | null> {
  const r = await api.autocomplete(threadId, 'model', [{ name: 'model', type: 3, value: ':providers:' }], 'model', signal).catch(e => {
    if (e instanceof ApiError && [401, 403, 404].includes(e.status)) throw e
    return null
  })
  const ids = (r?.choices ?? []).map(c => String(c.value)).filter(v => /^[\w.-]+\/$/.test(v)).map(v => v.slice(0, -1))
  return ids.length ? ids : null
}

// The extra lookup is optional. Never hold the first answer beyond the bot's
// original discovery budget, or let a late reply satisfy a subsequent open.
async function confirm<T>(start: number, parent: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  parent.addEventListener('abort', abort)
  const timer = setTimeout(abort, Math.max(0, start + 2500 - Date.now()))
  const expiry = new Promise<null>(done => controller.signal.addEventListener('abort', () => done(null)))
  try {
    return await Promise.race([read(controller.signal), expiry])
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) return null
    throw e
  } finally {
    clearTimeout(timer)
    parent.removeEventListener('abort', abort)
  }
}

const CHANGED = 'The catalogue changed. Open Model again.'
// Why a read came to nothing: the connection went, or what it was asked of is another now.
const retired = () => (store.data.online ? new Error(CHANGED) : new ApiError(0, 'Couldn’t connect to the hub.'))
/** Opened again before the bot answered. A pick already made from the first list goes by the second's answer. */
class Reopened extends Error {
  constructor(readonly next: MenuRead) { super(CHANGED) }
}
export async function latestModels(read: Promise<ModelChoice[]>): Promise<ModelChoice[]> {
  return read.catch((e) => {
    if (e instanceof Reopened && e.next.read) return latestModels(e.next.read)
    throw e
  })
}

// A cold bot can answer before all its providers have registered. For a short
// first page confirm the choices themselves; for a capped page confirm the
// provider names before fetching their pages. A warm open needs no extra call.
export function menuModels(threadId: string, active?: ThreadModel) {
  const current = catalogueGuard([threadId]), key = keyOf(threadId)
  const previous = menus.get(key)
  const request = new AbortController()
  const open: MenuRead = { route: catalogueKey(threadId), at: Date.now(), request }
  if (previous) previous.next = open
  previous?.request?.abort()
  menus.set(key, open)
  const changed = () => (open.next?.route === open.route && current() ? new Reopened(open.next) : retired())
  const check = () => {
    if (request.signal.aborted || !current() || menus.get(key) !== open) throw changed()
  }
  // A new open owns its own first request. A stalled answer from the previous
  // account or route must neither block it nor populate its preview.
  const stop = store.subscribe(() => { if (!current()) request.abort() })
  const cancelled = new Promise<never>((_, reject) => request.signal.addEventListener('abort', () => reject(changed())))
  open.read = Promise.race([readMenu(threadId, active, open, previous, request.signal, check), cancelled]).finally(() => {
    stop()
    delete open.request
    request.abort()
  })
  return open.read
}

async function readMenu(threadId: string, active: ThreadModel | undefined, open: MenuRead, previous: MenuRead | undefined, signal: AbortSignal, check: () => void) {
  let list = await modelsFor(threadId, '', signal)
  check()
  let named = list.length >= 25 ? await providersFor(threadId, signal) : null
  check()
  // Cost labels and ranking can change on a warm list. Show the new answer
  // immediately when the inventory is the same.
  const signature = () => JSON.stringify([list.map(m => m.value).sort(), named])
  const warm = previous?.route === open.route && previous.first === signature() && open.at - previous.at < 60_000
  if (!warm && (list.length < 25 || named) && Date.now() - open.at < 2500) {
    // Only an unconfirmed, fast answer needs a discovery window. The bot
    // normally spent this time waiting for its own model.updated already.
    const left = open.at + 450 - Date.now()
    if (left > 0) await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, left)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    })
    check()
    if (list.length < 25) {
      list = await confirm(open.at, signal, retry => modelsFor(threadId, '', retry)) ?? list
      check()
      if (list.length >= 25) named = await providersFor(threadId, signal)
    } else if (named) {
      named = await confirm(open.at, signal, retry => providersFor(threadId, retry)) ?? named
    }
    check()
  }
  const finish = (rows: ModelChoice[]) => {
    check()
    open.first = signature()
    return keep(threadId, rows)
  }
  if (list.length < 25) return finish(list)
  const providers = new Set(history().items.map(k => k.split('/')[0]))
  const wanted = new Set(named ?? ['anthropic', 'openai', active?.provider, ...[...providers].slice(0, 5)])
  const pages = await Promise.all([...wanted].filter((v): v is string => !!v && /^[\w.-]+$/.test(v)).map(id =>
    modelsFor(threadId, `${id}/`, signal).then(rows => rows.filter(m => m.provider === id), e => {
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) throw e
      return list.filter(m => m.provider === id)
    })))
  // Authoritative provider pages replace earlier rows while keeping the
  // original order (the bot puts the selected model first). Older bots or a
  // capped provider list may have search hits outside the requested pages.
  const fresh = new Map(pages.flat().map(m => [m.value, m]))
  const first = list.filter(m => fresh.has(m.value) || ((!named || named.length >= 25) && !wanted.has(m.provider)))
  return finish(orderModels([...new Map([...first, ...fresh.values()].map(m => [m.value, m])).values()], []))
}

/** The bot answering /model in this thread takes a model by name (no menu). */
export function switchesDirect(threadId: string) {
  return store.commandsFor(threadId).some((c) => c.name === 'model' && c.options?.some((o) => o.name === 'model'))
}

// Thread-specific and read-only. A project catalogue can put a sibling's
// model first. Older bots that only return search matches cannot vouch for it.
export async function selectedModel(threadId: string): Promise<ThreadModel | undefined> {
  if (!switchesDirect(threadId)) return
  const viewer = store.viewerGuard()
  const { accessVersion, viewerVersion } = store.data
  const result = await api.autocomplete(threadId, 'model', [{ name: 'model', type: 3, value: ':current:' }], 'model')
  if (!viewer() || accessVersion !== store.data.accessVersion || viewerVersion !== store.data.viewerVersion || result.choices.length !== 1) return
  const choice = result.choices[0]!
  if (!('current_effort' in choice) || typeof choice.current_effort !== 'string' || !/^[\w.-]{1,40}$/.test(choice.current_effort)) return
  if (typeof choice.value !== 'string' || !/^[\w.:-]+\/[\w.:/-]+$/.test(choice.value)) return
  const { id, provider } = parseChoice(choice)
  return { id, provider, effort: choice.current_effort }
}

// One list per project channel: a thread's bot answers for its project's folder.
const keyOf = (threadId: string) => {
  const { state, sessions } = store.data
  const thread = state?.threads.find((t: Channel) => t.id === threadId)
  const machine = sessions[threadId]?.machine ?? machineOf(state, thread ?? state?.channels.find(c => c.id === threadId))
  return JSON.stringify([thread?.parent_id ?? threadId, machine, sessions[threadId]?.projectId])
}

// The viewer can keep the same identity across an access refresh. Bind a
// lookup to the original thread and route, not just the account or model id.
export function catalogueKey(id: string) {
  const s = store.data.sessions[id]
  return JSON.stringify([askedUnder(id), s?.state === 'busy' ? s.runStartedAt ?? s.since : null])
}
const askedUnder = (id: string) => {
  const { accessVersion, viewerVersion, pendingAccess } = store.data
  return JSON.stringify([accessVersion, viewerVersion, !!pendingAccess, routeOf(id)])
}
const routeOf = (id: string) => {
  const s = store.data.sessions[id]
  return [id, keyOf(id), s?.machine, s?.projectId, s?.model?.provider, s?.model?.id]
}
// A run by its start: null for none, undefined while its start is not known, as from a lost connection until the list of
// sessions is read again. `since` does not stand in for it: it moves with every step.
const runOf = (id: string) => (store.data.sessions[id]?.state === 'busy' ? store.data.sessions[id]!.runStartedAt ?? undefined : null)
const sameRun = (a: number | null | undefined, b: number | null | undefined) => a === b || (a === undefined ? b !== null : b === undefined && a !== null)

const guard = (ids: string[], key: (id: string) => string) => {
  const viewer = store.viewerGuard(), keys = ids.map(key), runs = ids.map(runOf)
  return () => viewer() && !store.data.pendingAccess && ids.every((id, i) => key(id) === keys[i] && sameRun(runs[i], runOf(id)))
}

export const catalogueGuard = (ids: string[]) => guard(ids, askedUnder)

/** What a list he has open stands on: the thread, its route, its run and his rights there. A read is retired by a lost
 *  connection (catalogueGuard); a list that was read is not, and what he picks from it is still set. */
export const openedGuard = (ids: string[]) => guard(ids, (id) => JSON.stringify([grantOf(store.data, id), routeOf(id)]))

// Logos and display names can coincide across providers.
export function choiceName(m: ModelChoice, list: ModelChoice[]) {
  return list.some(other => other.name === m.name && other.value !== m.value) ? `${m.name} (${m.value})` : m.name
}

/** A /model autocomplete choice ("Maker · Model", providerID/modelID) as a model. */
export function parseChoice(choice: Offer): ModelChoice {
  const value = String(choice.value)
  const slash = value.indexOf('/')
  const [maker, ...rest] = choice.name.split(' · ')
  return { value, name: rest.length ? rest.join(' · ') : choice.name, maker: rest.length ? maker! : '', provider: value.slice(0, slash), id: value.slice(slash + 1), released: choice.released, access: choice.access }
}

/** The models the thread's bot can switch to. */
export function modelsFor(threadId: string, query = '', signal?: AbortSignal): Promise<ModelChoice[]> {
  const valid = catalogueGuard([threadId])
  const load = async () => {
    if (!valid()) throw new Error('Checking model access. Try again.')
    const r = await api.autocomplete(threadId, 'model', [{ name: 'model', type: 3, value: query }], 'model', signal)
    if (!valid()) throw retired()
    return orderModels(r.choices.map(parseChoice), [])
  }
  if (query || signal) return load()
  const key = catalogueKey(threadId)
  const hit = lists.get(key)
  if (hit) return hit
  const list = load().finally(() => { if (lists.get(key) === list) lists.delete(key) })
  lists.set(key, list)
  return list
}

/** What finds a model: its name, its number, who makes it. */
export const modelCalled = (m: Pick<ModelChoice, 'name' | 'id' | 'maker' | 'provider'>): Called =>
  ({ names: [m.name, m.id, `${m.maker} ${m.name}`], also: `${m.name} ${m.id} ${m.maker} ${m.provider}${m.provider === 'openai' ? ' chatgpt' : ''}` })
/** The bot looks for the words as they stand. Where that is nothing ("opus5", "5.6 opus", "oups"), those of this thread that fit. */
export async function modelsNamed(threadId: string, query: string): Promise<ModelChoice[]> {
  const rows = await modelsFor(threadId, query)
  if (rows.length || !query.trim()) return rows
  return found(knownModels(threadId) ?? await modelsFor(threadId), query, modelCalled)
}

/** The thinking levels of `model` (providerID/modelID), "None (default)" first. */
export async function levelsFor(threadId: string, model?: string): Promise<Level[]> {
  const current = catalogueGuard([threadId])
  if (!current()) throw new Error('Checking model access. Try again.')
  const options = model ? [{ name: 'model', type: 3, value: model }] : []
  const r = await api.autocomplete(threadId, 'model', [...options, { name: 'variant', type: 3, value: '' }], 'variant')
  if (!current()) throw retired()
  const levels = r.choices.map((c) => ({ value: String(c.value), name: c.name }))
  if (model) knownLevelLists.set(`${keyOf(threadId)} ${model}`, levels)
  return levels
}
// The last levels the bot gave for a model, for a Reasoning sheet to open on (ModelMenus.tsx).
const knownLevelLists = new Map<string, Level[]>()
store.onViewerChange(() => knownLevelLists.clear())
export const knownLevels = (threadId: string, model: string) => knownLevelLists.get(`${keyOf(threadId)} ${model}`)

// A project's short autocomplete list can omit a thread's active model.
// With model omitted, the bot resolves both lookup and change on that session.
export async function reasoningFor(threadId: string, snapshot?: ThreadModel) {
  const valid = catalogueGuard([threadId]), opened = openedGuard([threadId])
  const list = await modelsFor(threadId)
  if (!valid()) throw new Error('The account changed.')
  const model = store.data.sessions[threadId]?.model ?? snapshot
  // A sibling can populate the short project page with the same id on a
  // different provider. Without an exact route let this session resolve it.
  const choice = model?.provider ? inUse(list, model) : null
  const matches = (live?: ThreadModel) => opened() && (choice
    ? inUse(list, live)?.value === choice.value
    : live?.id === model?.id && live?.provider === model?.provider && live?.name === model?.name)
  const levels = await levelsFor(threadId, choice?.value)
  if (!valid()) throw new Error('The model changed. Pick a level again.')
  return { model, choice, levels, matches }
}

/** Read each project's catalogue once, keeping the first one's order. */
async function shared<T extends { value: string }>(threadIds: string[], load: (id: string) => Promise<T[]>): Promise<T[]> {
  const keys = new Map<string, string>()
  for (const id of threadIds) if (!keys.has(keyOf(id))) keys.set(keyOf(id), id)
  const all = await Promise.all([...keys.values()].map(load))
  const [first = [], ...rest] = all
  return first.filter((m) => rest.every((list) => list.some((o) => o.value === m.value)))
}

export async function commonModels(ids: string[], query = '', catalogues?: Map<string, ModelChoice[]>) {
  const access = new Map<string, Set<Offer['access']>>()
  const list = await shared(ids, async id => {
    const rows = await modelsNamed(id, query)
    if (catalogues) for (const thread of ids) if (keyOf(thread) === keyOf(id)) catalogues.set(thread, rows)
    for (const m of rows) {
      const routes = access.get(m.value) ?? new Set<Offer['access']>()
      routes.add(m.access)
      access.set(m.value, routes)
    }
    return rows
  })
  return orderModels(list.map(m => {
    const routes = access.get(m.value)!
    return routes.size === 1 ? m : { ...m, access: routes.has('api') ? 'api' as const : 'unknown' as const }
  }), query ? [] : frequent(history().items))
}
export const commonLevels = (ids: string[], model: string) => shared(ids, id => levelsFor(id, model))

export type Change = { model?: string; variant?: string }

/** Switch one thread's session: model and/or level, from its next step. */
export async function switchModel(threadId: string, change: Change) {
  const options = [
    ...(change.model ? [{ name: 'model', type: 3, value: change.model }] : []),
    ...(change.variant ? [{ name: 'variant', type: 3, value: change.variant }] : []),
    { name: 'scope', type: 3, value: 'session' },
  ]
  // The bot answers with its receipt; a refusal is its own reply in the thread.
  await botAnswered(api.command(threadId, 'model', options))
}

export type Outcome = { id: string; ok: boolean; error?: string }

/** The same change for many threads, a few at a time; each one's outcome. */
export async function switchMany(threadIds: string[], change: Change, progress?: (done: number) => void): Promise<Outcome[]> {
  const valid = store.viewerGuard()
  const out: Outcome[] = []
  let next = 0
  const worker = async () => {
    while (next < threadIds.length) {
      const id = threadIds[next++]!
      try {
        if (!valid()) throw new Error('The account changed.')
        await switchModel(id, change)
        out.push({ id, ok: true })
      } catch (e) {
        out.push({ id, ok: false, error: failureText(e) })
      }
      progress?.(out.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, threadIds.length) }, worker))
  if (valid() && change.model && out.some(o => o.ok)) notePick(change.model)
  return threadIds.map((id) => out.find((o) => o.id === id)!)
}

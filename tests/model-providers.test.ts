// The Model sheet lists every provider the bot has. Its /model autocomplete answers one page of 25,
// so with more models the sheet asks a page per provider; a provider never picked on this device
// was left out (20 Dec: a local model server and two others never showed). A bot that can, names
// its providers (":providers:"); an older one is asked as before.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, ApiError, type HubStateIn } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'
import { knownLevels, knownModels, levelsFor, menuModels } from '../web/src/models.ts'

const me = { id: '31', username: 'Owner' }
const state = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54' }, users: [me], guilds: [{ id: '12' }], guild: { id: '12' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0 }], threads: [], features: [], roles: {}, read: {}, mentions: {}, lasts: {} } as unknown as HubStateIn

// 32 models over 6 providers, the way the bot sorts them (by maker name, then model).
const PROVIDERS: [string, string, number][] = [['anthropic', 'Anthropic', 6], ['gateway', 'Gateway', 6], ['house', 'House', 8], ['local-gpu', 'Local GPU', 2], ['openai', 'OpenAI', 6], ['relay', 'Relay', 4]]
const MODELS = PROVIDERS.flatMap(([id, maker, n]) => Array.from({ length: n }, (_, i) => ({ name: `${maker} · Model ${i}`, value: `${id}/model-${i}` })))

// A bot as it answers /model's autocomplete: what contains the query, 25 at most.
function bot(namesProviders: boolean) {
  return vi.spyOn(api, 'autocomplete').mockImplementation(async (_channel, _name, options) => {
    const query = String((options as { value?: string }[])[0]?.value ?? '').toLowerCase()
    if (query === ':providers:' && namesProviders) return { choices: PROVIDERS.map(([id, maker]) => ({ name: maker, value: `${id}/` })) }
    return { choices: MODELS.filter((m) => `${m.name} ${m.value}`.toLowerCase().includes(query)).slice(0, 25) }
  })
}

beforeEach(async () => {
  class StorageCopy {
    [key: string]: unknown
    getItem(key: string) { return Object.hasOwn(this, key) ? String(this[key]) : null }
    setItem(key: string, value: string) { this[key] = String(value) }
    removeItem(key: string) { delete this[key] }
  }
  vi.stubGlobal('localStorage', new StorageCopy())
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] } as never)
  vi.spyOn(api, 'state').mockResolvedValue(structuredClone(state))
  await store.loadState()
  // A viewer handoff closes the old connection; each case starts connected.
  store.setOnline(true)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('every provider the bot names has its models in the sheet, also one never picked here', async () => {
  bot(true)
  const list = await menuModels('71')
  expect(new Set(list.map((m) => m.provider))).toEqual(new Set(PROVIDERS.map(([id]) => id)))
  expect(list).toHaveLength(MODELS.length)
})

test('a bot that does not name its providers is asked as before', async () => {
  bot(false)
  const list = await menuModels('71')
  for (const id of ['anthropic', 'openai']) expect(list.filter((m) => m.provider === id)).toHaveLength(6)
  expect(list.every((m) => MODELS.some((o) => o.value === m.value))).toBe(true)
})

test('a short first page expands past 25 and a warm sheet makes just one lookup per page', async () => {
  const ask = bot(true)
  ask.mockResolvedValueOnce({ choices: MODELS.slice(0, 3) })
  const first = await menuModels('71')
  expect(first).toHaveLength(MODELS.length)
  ask.mockClear()
  expect(await menuModels('71')).toEqual(first)
  expect(ask).toHaveBeenCalledTimes(2 + PROVIDERS.length)
})

test('a genuinely small project is confirmed once and accepts a later reduction', async () => {
  const ask = vi.spyOn(api, 'autocomplete').mockResolvedValue({ choices: MODELS.slice(0, 2) })
  const first = await menuModels('72')
  expect(first).toHaveLength(2)
  expect(ask).toHaveBeenCalledTimes(2)
  ask.mockClear()
  expect(await menuModels('72')).toEqual(first)
  expect(ask).toHaveBeenCalledTimes(1)
  ask.mockResolvedValue({ choices: MODELS.slice(0, 1) })
  expect(await menuModels('72')).toHaveLength(1)
  expect(knownModels('72')).toHaveLength(1)
})

test('a changed cost on a warm list appears immediately, without another discovery window', async () => {
  const ask = vi.spyOn(api, 'autocomplete').mockResolvedValue({ choices: MODELS.slice(0, 2) })
  await menuModels('77')
  ask.mockClear()
  const paid = { ...MODELS[0]!, access: 'api' }
  ask.mockResolvedValue({ choices: [paid, MODELS[1]!] })
  expect((await menuModels('77')).find(m => m.value === MODELS[0]!.value)?.access).toBe('api')
  expect(ask).toHaveBeenCalledTimes(1)
})

test('offline during a second look retains the first answer, but a refusal cannot be reused', async () => {
  const choices = MODELS.slice(0, 2)
  const ask = vi.spyOn(api, 'autocomplete').mockResolvedValueOnce({ choices }).mockRejectedValueOnce(new ApiError(0, 'offline'))
  expect(await menuModels('78')).toHaveLength(2)
  ask.mockResolvedValueOnce({ choices }).mockRejectedValueOnce(new ApiError(403, 'permission'))
  await expect(menuModels('79')).rejects.toThrow(/permission/)
  expect(knownModels('79')).toBeUndefined()
})

test('a named page keeps the selected model first among equal choices and appends new rows', async () => {
  const ask = bot(true)
  const selected = MODELS.at(-1)!
  ask.mockResolvedValueOnce({ choices: [selected, ...MODELS.slice(0, 24)] })
  const list = await menuModels('80')
  expect(list[0]!.value).toBe(selected.value)
  expect(new Set(list.map(m => m.value)).size).toBe(MODELS.length)
})

test('a full cold search follows a later provider response without reopening', async () => {
  const ask = bot(true)
  ask.mockResolvedValueOnce({ choices: MODELS.slice(0, 25) })
    .mockResolvedValueOnce({ choices: PROVIDERS.slice(0, 3).map(([id, maker]) => ({ name: maker, value: `${id}/` })) })
  expect(await menuModels('81')).toHaveLength(MODELS.length)
})

test('an optional confirmation cannot hold the sheet past the lookup deadline or overwrite a later answer', async () => {
  const late = Promise.withResolvers<{ choices: typeof MODELS }>()
  const ask = vi.spyOn(api, 'autocomplete').mockResolvedValueOnce({ choices: MODELS.slice(0, 2) })
    .mockReturnValueOnce(late.promise).mockResolvedValue({ choices: MODELS.slice(0, 4) })
  vi.useFakeTimers()
  try {
    let shown = 0
    const opening = menuModels('82').then(rows => { shown = rows.length })
    await vi.advanceTimersByTimeAsync(2500)
    expect(shown).toBe(2)
    await opening
    expect(ask.mock.calls[1]?.[4]?.aborted).toBe(true)
    const next = menuModels('82')
    await vi.advanceTimersByTimeAsync(2500)
    expect(await next).toHaveLength(4)
    late.resolve({ choices: MODELS.slice(0, 1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(knownModels('82')).toHaveLength(4)
  } finally { late.resolve({ choices: [] }); vi.useRealTimers() }
})

test('provider pages replace a transient provider and retired model from the short search', async () => {
  const ask = bot(true)
  const obsolete = [
    { name: 'Removed · Old', value: 'obsolete/old' },
    { name: 'House · Retired', value: 'house/retired' },
  ]
  ask.mockResolvedValueOnce({ choices: [...obsolete, ...MODELS.slice(0, 23)] })
  const list = await menuModels('73')
  expect(list.map(m => m.value).sort()).toEqual(MODELS.map(m => m.value).sort())
})

for (const reason of ['viewer', 'access', 'machine']) test(`a ${reason} change during confirmation discards the late result`, async () => {
  const original = { ...store.data }
  const id = '74'
  let sameViewer = true
  vi.spyOn(store, 'viewerGuard').mockImplementation(() => () => sameViewer)
  const ask = vi.spyOn(api, 'autocomplete').mockResolvedValueOnce({ choices: MODELS.slice(0, 1) })
  ask.mockImplementation(async () => {
    if (reason === 'viewer') sameViewer = false
    if (reason === 'access') store.data.accessVersion = (store.data.accessVersion ?? 0) + 1
    if (reason === 'machine') store.data.sessions = { ...store.data.sessions, [id]: { machine: 'other' } as never }
    return { choices: MODELS.slice(0, 4) }
  })
  try {
    await expect(menuModels(id)).rejects.toThrow(/changed/)
    expect(knownModels(id)).toBeUndefined()
  } finally {
    Object.assign(store.data, original)
    expect(knownModels(id)).toBeUndefined()
  }
})

test('a delayed provider page cannot overwrite a newer small catalogue for the same project', async () => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const ask = bot(true)
  ask.mockResolvedValueOnce({ choices: MODELS.slice(0, 25) })
    .mockImplementationOnce(async () => { started.resolve(); await release.promise; return { choices: [{ name: 'House', value: 'house/' }] } })
  const earlier = menuModels('75').catch(() => null)
  await started.promise
  ask.mockResolvedValue({ choices: MODELS.slice(0, 2) })
  const recent = await menuModels('75')
  release.resolve()
  await earlier
  expect(knownModels('75')).toEqual(recent)
})

test('a machine change never displays the other machine’s saved list', async () => {
  const sessions = store.data.sessions
  vi.spyOn(api, 'autocomplete').mockResolvedValue({ choices: MODELS.slice(0, 2) })
  try {
    store.data.sessions = { ...sessions, '76': { machine: 'desk' } as never }
    const first = await menuModels('76')
    store.data.sessions = { ...sessions, '76': { machine: 'laptop' } as never }
    expect(knownModels('76')).toBeUndefined()
    store.data.sessions = { ...sessions, '76': { machine: 'desk' } as never }
    expect(knownModels('76')).toEqual(first)
  } finally { store.data.sessions = sessions }
})

async function project(id: string, projectId: string) {
  vi.mocked(api.overview).mockResolvedValue({ machines: [], sessions: [
    { id, title: 'Fixture', projectId, project: projectId, machine: 'desk', state: 'idle', since: '', lastMessageId: null },
  ] })
  await store.loadOverview()
}

test('the same channel on the same machine cannot show a previous project’s preview', async () => {
  vi.spyOn(api, 'autocomplete').mockResolvedValue({ choices: MODELS.slice(0, 2) })
  await project('83', 'before')
  const before = await menuModels('83')
  await project('83', 'after')
  expect(knownModels('83')).toBeUndefined()
  await project('83', 'before')
  expect(knownModels('83')).toEqual(before)
})

test('reasoning levels from a previous project cannot fill the new picker', async () => {
  const late = Promise.withResolvers<{ choices: typeof MODELS }>()
  vi.spyOn(api, 'autocomplete').mockReturnValueOnce(late.promise)
  await project('86', 'first')
  const model = MODELS[0]!.value
  const levels = levelsFor('86', model)
  await project('86', 'second')
  late.resolve({ choices: [{ name: 'High', value: 'high' }] })
  await expect(levels).rejects.toThrow(/changed/)
  expect(knownLevels('86', model)).toBeUndefined()
})

for (const [reason, id] of [['project', '84'], ['viewer', '87'], ['access', '88'], ['reopen', '89']] as const) test(`cancel a stalled first request on ${reason} before a late reply arrives`, async () => {
  await project(id, 'first')
  const late = Promise.withResolvers<{ choices: typeof MODELS }>()
  const ask = vi.spyOn(api, 'autocomplete').mockReturnValueOnce(late.promise)
    .mockResolvedValue({ choices: MODELS.slice(0, 2) })
  let cancelled = false
  const opening = menuModels(id).catch(() => { cancelled = true })
  let next: ReturnType<typeof menuModels> | undefined
  try {
    if (reason === 'project') await project(id, 'second')
    if (reason === 'viewer') {
      const replacement = structuredClone(state)
      const nextViewer = { ...me, id: '39' }
      replacement.me = nextViewer
      replacement.users = [nextViewer]
      vi.mocked(api.state).mockResolvedValueOnce(replacement)
      await store.loadState()
    }
    if (reason === 'access') store.setOnline(false)
    if (reason === 'reopen') next = menuModels(id)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ask.mock.calls[0]?.[4]?.aborted).toBe(true)
    expect(cancelled).toBe(true)
    if (next) expect(await next).toHaveLength(2)
    else expect(knownModels(id)).toBeUndefined()
  } finally {
    late.resolve({ choices: MODELS.slice(0, 4) })
    await opening
    await next
  }
  if (next) expect(knownModels(id)).toHaveLength(2)
  else expect(knownModels(id)).toBeUndefined()
})

test('a newer open interrupts an optional confirmation without waiting for its deadline', async () => {
  const late = Promise.withResolvers<{ choices: typeof MODELS }>()
  const ask = vi.spyOn(api, 'autocomplete').mockResolvedValueOnce({ choices: MODELS.slice(0, 2) })
    .mockReturnValueOnce(late.promise).mockResolvedValue({ choices: MODELS.slice(0, 4) })
  vi.useFakeTimers()
  try {
    let cancelled = false
    const opening = menuModels('85').catch(() => { cancelled = true })
    await vi.advanceTimersByTimeAsync(500)
    const next = menuModels('85')
    await vi.advanceTimersByTimeAsync(500)
    expect(await next).toHaveLength(4)
    expect(ask.mock.calls[1]?.[4]?.aborted).toBe(true)
    expect(cancelled).toBe(true)
    await opening
    late.resolve({ choices: MODELS.slice(0, 1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(knownModels('85')).toHaveLength(4)
  } finally { late.resolve({ choices: [] }); vi.useRealTimers() }
})

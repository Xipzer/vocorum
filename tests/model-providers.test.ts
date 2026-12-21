// The Model sheet lists every provider the bot has. Its /model autocomplete answers one page of 25,
// so with more models the sheet asks a page per provider; a provider never picked on this device
// was left out (20 Dec: a local model server and two others never showed). A bot that can, names
// its providers (":providers:"); an older one is asked as before.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'
import { menuModels } from '../web/src/models.ts'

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
  store.setOnline(true)
  await store.loadState()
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

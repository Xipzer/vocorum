// Who is asked to save the backup's key (web/src/save-key.ts): a phone in its share sheet, a browser by its own question, and
// nobody on the hub's own computer, where it would be lost with the hub. What a real browser then asks was looked at by hand.
import { afterEach, expect, test, vi } from 'vitest'

const at = vi.hoisted(() => ({ native: false, mobile: false, hub: false }))
vi.mock('../web/src/native.ts', () => ({ get native() { return at.native } }))
vi.mock('../web/src/viewport.ts', () => ({ isMobile: () => at.mobile }))
vi.mock('../web/src/why-away.ts', () => ({ atHub: () => at.hub }))
const { keySaver } = await import('../web/src/save-key.ts')

const asked: unknown[] = []
const browser = (share?: (what: object) => Promise<void>) => {
  vi.stubGlobal('window', { PasswordCredential: class { constructor(readonly data: object) {} } })
  vi.stubGlobal('navigator', { credentials: { store: async ({ data }: { data: object }) => void asked.push(data) }, ...(share && { share }) })
}
afterEach(() => { Object.assign(at, { native: false, mobile: false, hub: false }); asked.length = 0; vi.unstubAllGlobals() })

test('a browser on another computer is asked to save it as a password', async () => {
  browser()
  expect(await keySaver()!('EXAMP-0EKEY')).toBe(true)
  expect(asked).toEqual([{ id: 'Vocorum backup', name: 'Vocorum backup', password: 'EXAMP-0EKEY' }])
  for (const where of [{ hub: true }, { native: true }]) {
    Object.assign(at, { native: false, hub: false }, where)
    expect(keySaver(), JSON.stringify(where)).toBeNull()
  }
  at.native = false
  at.hub = false
  vi.stubGlobal('window', {})
  expect(keySaver(), 'one that has no such question').toBeNull()
})

test('a phone has its share sheet, and one he leaves is no failure', async () => {
  at.mobile = true
  const sheet = vi.fn(async (_: object) => {})
  browser(sheet)
  expect(await keySaver()!('EXAMP-0EKEY')).toBe(true)
  expect(sheet.mock.calls[0]![0]).toEqual({ title: 'Vocorum backup', text: 'The key of my Vocorum backup: EXAMP-0EKEY' })
  // A narrow window on the hub's own computer.
  at.hub = true
  expect(keySaver()).toBeNull()
  at.hub = false
  sheet.mockRejectedValueOnce(Object.assign(new Error('left'), { name: 'AbortError' }))
  expect(await keySaver()!('EXAMP-0EKEY')).toBe(false)
  sheet.mockRejectedValueOnce(new Error('broken'))
  await expect(keySaver()!('EXAMP-0EKEY')).rejects.toThrow('broken')
  browser()
  expect(keySaver()).toBeNull()
})

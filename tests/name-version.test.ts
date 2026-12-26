// Every message on screen is drawn again when a name in its words can be another (web/src/store.ts nameVersion), and only then.
import { expect, test } from 'vitest'
import type { Channel, HubState } from '../web/src/api.ts'
import { allChats, nameOfChannel, nameVersion, store } from '../web/src/store.ts'
import { plain } from '../web/src/text.ts'

const chat = (id: string, name: string): Channel => ({ id, name, type: 11, guild_id: '1', parent_id: '2' })
let rows = [chat('11', 'Harbour'), chat('12', 'Tides'), chat('13', 'Boats')]
const show = (next: Channel[]) => {
  rows = next
  store.data.state = { me: { id: '9' }, channels: [], threads: rows, users: [] } as unknown as HubState
  return nameVersion(store.data.state)
}
const named = (id: string, name: string) => rows.map((c) => (c.id === id ? { ...c, name } : c))

test('a name nobody was told changes nothing; one that was told, one that comes and one that goes do', () => {
  let was = show(rows)
  expect(show(named('12', 'High water'))).toBe(was)
  expect(nameOfChannel('12')).toBe('High water')
  expect(nameOfChannel('14')).toBeNull()
  expect(show(named('11', 'Quay'))).toBe(was)
  const changes: Array<[string, () => Channel[]]> = [
    ['renamed', () => named('12', 'Low water')],
    ['made', () => [...rows, chat('14', 'Nets')]],
    ['gone', () => rows.filter((c) => c.id !== '12')],
  ]
  for (const [what, next] of changes) {
    const now = show(next())
    expect(now, what).toBeGreaterThan(was)
    expect(show([...rows]), what).toBe(now)
    // Drawn again, the page asks again.
    for (const id of ['12', '14']) nameOfChannel(id)
    was = now
  }
})

test('a name nobody asked for again since the last change is forgotten: the words that had it are gone', () => {
  show([chat('16', 'Harbour'), chat('17', 'Tides')])
  for (const id of ['16', '17']) nameOfChannel(id)
  const was = show(named('16', 'Quay'))
  nameOfChannel('16')
  expect(show(named('17', 'High water'))).toBe(was)
  expect(show(named('16', 'Pier'))).toBeGreaterThan(was)
})

test('one who asks in the moment of the change does not hide it from those told before', () => {
  const was = show([chat('21', 'Harbour')])
  nameOfChannel('21')
  store.data.state = { ...store.data.state!, threads: [chat('21', 'Quay')] }
  expect(nameOfChannel('21')).toBe('Quay')
  expect(nameVersion(store.data.state)).toBeGreaterThan(was)
})

test("a friend's thread has its name once his pass is known", () => {
  show([chat('41', 'Harbour')])
  nameOfChannel('42')
  const was = nameVersion(store.data.state)
  const pass = { '42': { name: 'Lighthouse', owner: 'Sam', state: 'open', ends_at: 0 } }
  store.data.state = { ...store.data.state!, passes: pass }
  const now = nameVersion(store.data.state)
  expect(now).toBeGreaterThan(was)
  expect(plain('See <#42>')).toBe('See #Lighthouse')
  expect(show([...rows, chat('43', 'Tides')])).toBeGreaterThan(now)
})

test('a menu to choose a chat from hears of each one made or gone, and of a new name of one that stands in it', () => {
  // As the page asks for one: those that are open.
  const menu = () => allChats(store.data.state!).filter((c) => c.id !== '32').map((c) => nameOfChannel(c.id))
  let was = show([chat('31', 'Harbour'), chat('32', 'Tides')])
  expect(menu()).toEqual(['Harbour'])
  expect(show(named('32', 'High water'))).toBe(was)
  for (const next of [() => [...rows, chat('33', 'Boats')], () => named('31', 'Quay'), () => [rows[0]!, rows[1]!, chat('34', 'Nets')], () => rows.slice(1)]) {
    const now = show(next())
    expect(now).toBeGreaterThan(was)
    menu()
    was = now
  }
  // Gone from the page itself: chats come and go unnoticed again.
  was = show([...rows, chat('35', 'Ropes')])
  expect(show([...rows, chat('36', 'Sails')])).toBe(was)
})

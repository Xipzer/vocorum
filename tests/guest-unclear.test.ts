// A guest's state that lacks something is shown as nothing, never as the ordinary window (web/src/guests/unclear.ts).
import { expect, test } from 'vitest'
import { guestOrNothing } from '../web/src/guests/unclear.ts'

const said = { me: { id: '1' }, hub_owner: true, features: ['guests-v1'], channels: [{ id: '5' }], threads: [{ id: '6' }], guilds: [{ id: '7' }], users: [{ id: '1' }, { id: '2' }], machines: [{ name: 'desk' }], guest: true as unknown }

test('a member and a guest the page understands are left as they are', () => {
  for (const state of [{ ...said, guest: undefined }, { ...said, guest: false }, said]) expect(guestOrNothing(state)).toBe(state)
})

test('anything unclear about a guest is an empty guest', () => {
  for (const state of [{ ...said, features: [] }, { ...said, features: undefined as unknown as string[] }, { ...said, guest: 'viewer' }, { ...said, guest: null }, { ...said, guest: {} }]) {
    expect(guestOrNothing(state)).toMatchObject({ guest: true, hub_owner: false, channels: [], threads: [], guilds: [], users: [{ id: '1' }], machines: [] })
  }
})

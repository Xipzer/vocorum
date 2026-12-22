// Dock, version 1: two throwaway hubs on one machine, each with its own owner and device.
// Nothing is shared or exposed: both hubs listen on loopback in temporary folders.
// The dock steps are listed as todo until the protocol (dock-protocol.md) is agreed.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

type TestHub = Awaited<ReturnType<typeof startTestHub>>

describe('dock between two hubs', () => {
  let home: TestHub
  let friend: TestHub
  let homeDevice: TestDevice
  let friendDevice: TestDevice

  beforeAll(async () => {
    ;[home, friend] = await Promise.all([startTestHub(), startTestHub()])
    ;[homeDevice, friendDevice] = await Promise.all([pairedDevice(home.hub, 'home app'), pairedDevice(friend.hub, 'friend app')])
  })

  afterAll(async () => {
    await Promise.all([home?.cleanup(), friend?.cleanup()])
  })

  it('starts two separate hubs, each with its own owner, server and data', async () => {
    expect(home.paths.root).not.toBe(friend.paths.root)
    expect(home.config.guildId).not.toBe(friend.config.guildId)
    expect(home.config.ownerUserId).not.toBe(friend.config.ownerUserId)
    const [a, b] = await Promise.all([homeDevice.json('/client/state'), friendDevice.json('/client/state')])
    const ids = (state: { guilds?: Array<{ id: string }> }) => new Set((state.guilds ?? []).map((g) => g.id))
    expect(ids(a).size).toBeGreaterThan(0)
    expect(ids(b).size).toBeGreaterThan(0)
    for (const id of ids(a)) expect(ids(b).has(id)).toBe(false)
  })

  it.todo('docks with a one-time link and stays unverified until both devices finish SAS')
  it.todo('a mismatched SAS run leaves a lasting warning and no dock')
  it.todo('sends a text message each way; each hub stores only padded ciphertext')
  it.todo('holds mail for an offline device and delivers it when it returns')
  it.todo('the inviting hub orders commits; a second commit for the same epoch is told "epoch moved"')
  it.todo('a hub-made Add, an external commit or an external proposal is refused by the devices')
  it.todo('a fork shows "out of step" and is repaired by a fresh group with the pinned devices only')
  it.todo('removing a device blocks sending until every remaining device of the other person acknowledges it')
  it.todo('a removal hidden by the ordering hub stalls the remover, and no repair brings the removed device back')
  it.todo('an Add committed by the other person, or by an unpinned device, is refused')
  it.todo('a replaced hub CA stops mail until a pinned device of its owner confirms the new one')
  it.todo('no marker text, label or code appears in either hub folder, database, WAL, log or backup after a full run')
  it.todo('undock from either side drops queued mail at once and refuses anything later')
  it.todo('a replayed envelope is shown once')
})

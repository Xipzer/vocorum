// Dock, version 1: two throwaway hubs on one machine, each with its own owner and device.
// Nothing is shared or exposed: both hubs listen on loopback in temporary folders.
// Each dock step waits for the part it needs (dock-protocol.md section 9). While that part does not exist the
// step is a todo; once it exists, the step fails until it is written, so nothing passes empty.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

type TestHub = Awaited<ReturnType<typeof startTestHub>>

const root = path.resolve(import.meta.dirname, '..')
const PARTS = { hub: 'src/dock.ts', crate: 'crates/vocorum-dock/Cargo.toml' } as const

function step(name: string, needs: Array<keyof typeof PARTS>) {
  const present = needs.filter((part) => fs.existsSync(path.join(root, PARTS[part])))
  if (present.length === 0) return it.todo(name)
  it(name, () => {
    throw new Error(`Not written yet, but ${present.map((part) => PARTS[part]).join(' and ')} exists: write this step before landing it`)
  })
}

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

  step('docks with a one-time link and stays unverified until both devices finish SAS', ['hub', 'crate'])
  step('a mismatched SAS run leaves a lasting warning and no dock', ['crate'])
  step('sends a text message each way; each hub stores only padded ciphertext and no label', ['hub', 'crate'])
  step('holds mail for an offline device and delivers it when it returns', ['hub'])
  step('the inviting hub orders commits; a second commit for the same epoch is told "epoch moved"', ['hub'])
  step('a hub-made Add, an external commit or an external proposal is refused by the devices', ['crate'])
  step('an Add or Remove committed by the other person, or by an unpinned device, is refused', ['crate'])
  step('a fork shows "out of step" and is repaired by a fresh group with the pinned devices only', ['hub', 'crate'])
  step('after a removal is accepted, new messages cannot be read with the removed device keys', ['crate'])
  step('a device of the other person that has not caught up is shown and sends nothing until it has', ['crate'])
  step('a removal hidden by the ordering hub shows "not delivered", and no repair brings the removed device back', ['hub', 'crate'])
  step('adding, removing or repairing without a fresh user check is refused by the device and by its own hub', ['hub', 'crate'])
  step('a replaced hub CA stops mail until a pinned device of its owner confirms the new one', ['hub', 'crate'])
  step('undock from either side drops queued mail at once and refuses anything later', ['hub'])
  step('a replayed envelope is shown once', ['hub', 'crate'])
  step('no marker text, label or code appears in either hub folder, database, WAL, log or backup after a full run', ['hub', 'crate'])
})

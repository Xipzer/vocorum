// Starting a launchd agent, against a stand-in launchctl that behaves as launchd does: bootout
// returns before the agent is gone, and it cannot be loaded again until then.

import { expect, test } from 'vitest'
import { loadLaunchd } from '../src/platform.ts'

function launchd({ loaded = false, running = false, never = false, broken = false } = {}) {
  const s = { loaded, running, leaving: 0, calls: [] as string[] }
  const exec = async (cmd: string, [verb, ...rest]: string[]) => {
    if (cmd === 'plutil') {
      s.calls.push('lint')
      if (broken) throw Object.assign(new Error('Command failed'), { stdout: 'dev.vocorum.plist: Encountered unexpected element at line 4\n', stderr: '' })
      return ''
    }
    s.calls.push([verb, ...rest.filter((a) => a === '-k')].join(' '))
    const fail = (stderr: string) => Promise.reject(Object.assign(new Error('launchctl failed'), { stderr }))
    if (verb === 'print') return s.loaded ? '' : fail('Could not find service')
    if (verb === 'bootout') { s.leaving = 2; s.running = false; return '' }
    if (verb === 'bootstrap') {
      if (never) return fail('Bootstrap failed: 125: Domain does not support specified action')
      if (s.leaving && s.leaving--) return fail('Bootstrap failed: 5: Input/output error')
      s.loaded = s.running = true
      return ''
    }
    if (verb === 'kickstart') { s.running = true; return '' }
    return fail(`unknown ${verb}`)
  }
  return { s, exec }
}

test('a changed agent is loaded again once the old one is gone', async () => {
  const { s, exec } = launchd({ loaded: true, running: true })
  await loadLaunchd('vocorum', { changed: true, exec })
  expect(s.running).toBe(true)
  expect(s.calls).toEqual(['print', 'lint', 'bootout', 'bootstrap', 'bootstrap', 'bootstrap'])
})

test('a file launchd could not read leaves the old agent running', async () => {
  const { s, exec } = launchd({ loaded: true, running: true, broken: true })
  await expect(loadLaunchd('vocorum', { changed: true, exec })).rejects.toThrow(/still runs as it did.*unexpected element at line 4/)
  expect(s.running).toBe(true)
  expect(s.calls).toEqual(['print', 'lint'])
})

test('an agent that is as it was is started when it is stopped or was never loaded', async () => {
  for (const loaded of [true, false]) {
    const { s, exec } = launchd({ loaded })
    await loadLaunchd('vocorum', { exec })
    expect(s.running).toBe(true)
  }
  const { s, exec } = launchd({ loaded: true, running: true })
  await loadLaunchd('vocorum', { restart: true, exec })
  expect(s.calls).toEqual(['print', 'kickstart -k'])
})

test('what launchd refuses is an error that says why', async () => {
  const { exec } = launchd({ never: true })
  await expect(loadLaunchd('vocorum', { exec, waitMs: 600 })).rejects.toThrow(/dev\.vocorum could not be started: .*Domain does not support/)
})

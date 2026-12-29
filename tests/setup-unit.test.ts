import os from 'node:os'
import { expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { unitCommand, unitWords } from '../src/platform.ts'
import { earlierUnit, unitFile } from '../src/setup.ts'

test("setup writes anew the unit it wrote with an earlier version's flags, and leaves one that was changed by hand", () => {
  const paths = hubPaths('/srv/hub'), repo = '/srv/vocorum', now = unitFile(paths, repo)
  const before = unitFile(paths, repo, ['--optimize-for-size', '--max-semi-space-size=2'])
  expect(before).not.toBe(now)
  expect(before).toContain('--optimize-for-size --max-semi-space-size=2 /srv/vocorum/dist/hub.mjs start')
  // None of them let systemd hold the hub's ports over a restart.
  const plain = (text: string) => text.replace(/^(NotifyAccess|FileDescriptorStoreMax)=.*\n/gm, '')
  expect([before, unitFile(paths, repo, []), now].map((text) => earlierUnit(plain(text), paths, repo))).toEqual([true, true, true])
  expect(earlierUnit(now, paths, repo)).toBe(false)
  expect(earlierUnit(plain(before).replace('RestartSec=5', 'RestartSec=60'), paths, repo)).toBe(false)
  expect(earlierUnit(plain(before), paths, '/srv/another')).toBe(false)
})

test('a folder with a space, an accent or a sign of its own in its name is one word of a service', () => {
  const words = ['/srv/Max Müller/.vocorum-node/bin/node', '--flag=a b', '/srv/100%/$HOME/it\'s "here"', '--data-dir', 'C:\\x', '']
  expect(unitWords(unitCommand(words))).toEqual(words)
  // One without them stays as earlier versions wrote it.
  expect(unitCommand(['/usr/bin/node', '--max-semi-space-size=16', '/srv/zoë/vocorum/dist/hub.mjs', 'start'])).toBe('/usr/bin/node --max-semi-space-size=16 /srv/zoë/vocorum/dist/hub.mjs start')
  // A unit somebody wrote himself: either kind of quote, his own folder by its sign.
  expect(unitWords(`%h/bin/kimaki --data-dir '/srv/a b' --name="Sam Smith"`)).toEqual([`${os.homedir()}/bin/kimaki`, '--data-dir', '/srv/a b', '--name=Sam Smith'])

  const paths = hubPaths('/srv/Max Müller/.vocorum'), repo = '/srv/Max Müller/vocorum', now = unitFile(paths, repo)
  expect(now).toContain('ExecStart=' + unitCommand([process.execPath]))
  expect(now).toContain(' "/srv/Max Müller/vocorum/dist/hub.mjs" start\n')
  expect(now).toContain('\nEnvironment="VOCORUM_DIR=/srv/Max Müller/.vocorum"\n')
  // The one an earlier version left there never started, and is written anew.
  const bare = now.replace(/"/g, '')
  expect(earlierUnit(bare, paths, repo)).toBe(true)
  expect(earlierUnit(now, paths, repo)).toBe(false)
})

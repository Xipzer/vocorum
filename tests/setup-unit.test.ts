import { expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { earlierUnit, unitFile } from '../src/setup.ts'

test("setup writes anew the unit it wrote with an earlier version's flags, and leaves one that was changed by hand", () => {
  const paths = hubPaths('/srv/hub'), repo = '/srv/vocorum', now = unitFile(paths, repo)
  const before = unitFile(paths, repo, ['--optimize-for-size', '--max-semi-space-size=2'])
  expect(before).not.toBe(now)
  expect(before).toContain('--optimize-for-size --max-semi-space-size=2 /srv/vocorum/dist/hub.mjs start')
  expect([before, unitFile(paths, repo, [])].map((text) => earlierUnit(text, paths, repo))).toEqual([true, true])
  expect(earlierUnit(now, paths, repo)).toBe(false)
  expect(earlierUnit(before.replace('RestartSec=5', 'RestartSec=60'), paths, repo)).toBe(false)
  expect(earlierUnit(before, paths, '/srv/another')).toBe(false)
})

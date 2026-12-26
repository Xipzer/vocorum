// A transcript that has not changed is not read again to know which units it names, also not after the hub's next start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { unitNames } from '../src/services.ts'
import { TranscriptUnits } from '../src/transcript-units.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcripts-')), log = path.join(dir, 'greps')
const write = (id: string, text: string) => fs.writeFileSync(path.join(dir, `${id}.md`), text)
const units = () => new TranscriptUnits(t.hub, unitNames)
// The files each grep was given since the last ask; a whole read names the folder.
const read = () => { const all = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []; fs.rmSync(log, { force: true }); return all }

beforeAll(async () => {
  const bin = path.join(dir, 'bin'), real = ['/usr/bin/grep', '/bin/grep'].find((f) => fs.existsSync(f))!
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'grep'), `#!/bin/sh\nfor a; do case "$a" in ${dir}*) echo "$a" >> ${log};; esac; done\nexec ${real} "$@"\n`, { mode: 0o755 })
  vi.stubEnv('PATH', `${bin}:${process.env['PATH']}`)
  t = await startTestHub({ extensions: [] })
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await t.cleanup()
  fs.rmSync(dir, { recursive: true, force: true })
})

test.skipIf(process.platform !== 'linux')('each is read once, and again only when it was written', async () => {
  write('ses_a', 'systemctl --user restart shop-api.service\n')
  write('ses_b', 'wrote ~/.config/systemd/user/shop-web.service\n')
  write('ses_c', 'nothing of a unit\n')
  const all = units()
  expect(Object.fromEntries(await all.read(dir))).toEqual({ ses_a: ['shop-api'], ses_b: ['shop-web'] })
  expect(read()).toEqual([dir])
  // Past the few seconds in which a file counts as just written.
  await new Promise((r) => setTimeout(r, 5200))
  await all.read(dir)
  read()
  await all.read(dir)
  expect(read()).toEqual([])

  write('ses_c', 'systemctl --user start shop-feed.service\n')
  fs.rmSync(path.join(dir, 'ses_b.md'))
  expect(await all.read(dir)).toEqual([['ses_c', ['shop-feed']], ['ses_a', ['shop-api']]])
  expect(read()).toEqual([path.join(dir, 'ses_c.md')])
  // One that names it no more.
  write('ses_a', 'rewritten\n')
  expect(await all.read(dir)).toEqual([['ses_c', ['shop-feed']]])
  read()

  // The hub's next start.
  expect(await units().read(dir)).toEqual([['ses_c', ['shop-feed']]])
  expect(read()).not.toContain(dir)
}, 30_000)

test.skipIf(process.platform !== 'linux')('a clock that ran ahead and was set back hides none, and a whole read forgets what is named no more', async () => {
  const all = units(), now = Date.now.bind(Date)
  write('ses_a', 'systemctl --user restart shop-api.service\n')
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 3_600_000)
  await all.read(dir)
  clock.mockRestore()
  write('ses_a', 'systemctl --user restart shop-feed.service\n')
  write('ses_c', 'nothing any more\n')
  expect(await all.read(dir)).toEqual([['ses_a', ['shop-feed']]])
}, 30_000)

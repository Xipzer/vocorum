import { spawn } from 'node:child_process'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
// A test file as its worker runs one, with one case; seconds for the minutes.
const file = async (does: string, most = 60_000) => {
  const code = `import { spawn, spawnSync } from 'node:child_process'
    import { watchForHangs } from './tests/hang-watch.ts'
    const watch = watchForHangs({ name: 'a file', quiet: 2000, most: ${most}, every: 200, grace: 3000 }), alive = setInterval(() => {}, 1000)
    const context = { signal: new AbortController().signal, skip: (why) => { throw new Error('skipped: ' + why) } }, say = (w) => process.stdout.write(w + '\\n')
    watch.begins('its case', context)
    const over = (how) => { say(how); for (const next of [watch.ends, () => watch.begins('the next', context)]) try { next(); say('goes on') } catch (e) { say(e.message) }; watch.over(); clearInterval(alive) }
    ${does}`
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: root })
  let said = '', wrong = ''
  child.stdout.on('data', (d) => { said += d })
  child.stderr.on('data', (d) => { wrong += d })
  const signal = await new Promise((r) => child.once('close', (_, s) => r(s)))
  return { said: said.trim().split('\n'), wrong, signal }
}
const QUIET = 'nothing said and next to no processor used for 2 s'

test.skipIf(process.platform !== 'linux')('a case that waits for ever is ended with what it started, by name, and the rest of its file is not run', async () => {
  const { said, wrong } = await file(`const started = spawn('sleep', ['600']); started.on('exit', (_, s) => say('its child: ' + s)); context.signal.onabort = () => over(context.signal.reason.message)`)
  expect(wrong).toContain(`HUNG a file > its case: ${QUIET}; it is ended with what it started`)
  expect(said).toEqual(['its child: SIGKILL', `Hung: ${QUIET}`, `Hung: ${QUIET}`, 'skipped: the file was ended before it, as hung'])
}, 30_000)

test.skipIf(process.platform !== 'linux')('one that stands still in one call goes on once that is ended, and is red', async () => {
  const { said } = await file(`over('back: ' + spawnSync('sleep', ['600']).signal)`)
  expect(said).toEqual(['back: SIGKILL', `Hung: ${QUIET}`, 'skipped: the file was ended before it, as hung'])
}, 30_000)

test('one that says something, or works, is left alone; one that never ends has a limit all the same, and is stopped as a whole', async () => {
  const [talks, works, forever] = await Promise.all([
    file(`let n = 0; const t = setInterval(() => { watch.sign(); if (++n > 8) { clearInterval(t); over('done') } }, 500)`),
    file(`let n = 0; const t = setInterval(() => { for (const until = Date.now() + 150; Date.now() < until;); if (++n > 8) { clearInterval(t); over('done') } }, 500)`),
    file(`for (;;);`, 3000),
  ])
  expect([talks.said, works.said]).toEqual([['done', 'goes on', 'goes on'], ['done', 'goes on', 'goes on']])
  expect(forever.wrong).toContain('did not end by itself either and was stopped')
  expect(forever.signal).toBe('SIGKILL')
}, 60_000)

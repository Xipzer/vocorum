// When all a page keeps is on the device (device-db.ts, `kept`): the app lets the page go at that word (closing.rs).
import { expect, test } from 'vitest'
import { keeping, kept } from '../web/src/device-db.ts'

const over = async (work: Promise<unknown>) => {
  let is = false
  void work.then(() => { is = true })
  await new Promise((done) => setTimeout(done, 20))
  return () => is
}

test('with nothing under way it is said at once', async () => {
  await kept()
})

test('work in several steps counts to its last one, also where one of them fails', async () => {
  const steps = [1, 2, 3].map(() => Promise.withResolvers<void>())
  void (async () => {
    for (const { promise } of steps) await keeping(promise).catch(() => {})
  })()
  const said = await over(kept())
  steps[0]!.resolve()
  await new Promise((done) => setTimeout(done, 20))
  steps[1]!.reject(new Error('The device is full'))
  await new Promise((done) => setTimeout(done, 20))
  expect(said()).toBe(false)
  steps[2]!.resolve()
  await expect.poll(said).toBe(true)
})

test('what begins in the same moment as it is asked for counts too', async () => {
  const later = Promise.withResolvers<void>(), said = kept()
  void keeping(later.promise)
  const is = await over(said)
  expect(is()).toBe(false)
  later.resolve()
  await said
})

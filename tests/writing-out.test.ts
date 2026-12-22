import { afterEach, expect, test, vi } from 'vitest'
import { WritingOut } from '../web/src/writing.ts'

afterEach(() => vi.restoreAllMocks())

test('the first key and continued input renew inside ten seconds, never from a timer', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  const sent: unknown[] = []
  const typing = new WritingOut(() => sent.push(typing.signal()))
  typing.accept({ channel_id: 'chat', user_id: 'writer', scope: 'first' })
  for (let i = 0; i < 8000; i++) {
    now.mockReturnValue(i)
    typing.input('chat', 'writer')
  }
  expect(sent).toEqual([{ scope: 'first', pulse: 1 }])
  now.mockReturnValue(8000)
  typing.input('other', 'writer')
  typing.input('chat', 'other')
  expect(sent).toHaveLength(1)
  typing.input('chat', 'writer')
  typing.stop('other')
  typing.stop('chat')
  typing.stop('chat')
  expect(sent.slice(1)).toEqual([{ scope: 'first', pulse: 2 }, { scope: 'first', pulse: -3 }])
  typing.reset()
  expect(typing.signal()).toBeUndefined()
})

test('an input awaiting native focus dies on blur, replacement, reconnect or delay', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  for (const why of ['blur', 'connection', 'user', 'channel', 'late', 'current']) {
    now.mockReturnValue(0)
    const send = vi.fn()
    const typing = new WritingOut(send)
    typing.input('dm', 'person')
    if (why === 'blur') typing.stop('dm')
    if (why === 'connection') typing.reset()
    now.mockReturnValue(why === 'late' ? 2000 : 900)
    const ready = { channel_id: why === 'channel' ? 'new' : 'dm', user_id: why === 'user' ? 'other' : 'person', scope: 'new' }
    typing.accept(ready)
    typing.accept(ready)
    expect(send).toHaveBeenCalledTimes(why === 'current' ? 1 : 0)
  }
})

import { expect, test, vi } from 'vitest'
import { watchLoop } from '../src/loop-held.ts'

test('a thread that is held is written down once, with how much of it was work', async () => {
  const lines: string[] = [], stop = watchLoop((line) => void lines.push(line))
  const said = () => lines.map((line) => /held (\d+) ms, (\d+) of it at work$/.exec(line)!.slice(1).map(Number))
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900)
    await vi.waitFor(() => expect(lines).toHaveLength(1))
    const [[waited, idle]] = said() as [[number, number]]
    expect(waited).toBeGreaterThan(600)
    expect(idle).toBeLessThan(waited / 2)
    for (const until = performance.now() + 900; performance.now() < until;);
    await vi.waitFor(() => expect(lines).toHaveLength(2))
    expect(said()[1]![0]).toBeGreaterThan(600)
    expect(said()[1]![1]).toBeGreaterThan(idle)
  } finally {
    stop()
  }
})

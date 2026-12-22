// The lines of several logs as one list: joined over time without a false neighbour, and with repeats folded.
import { expect, test } from 'vitest'
import { foldLines, joinLines, mergeLogs, type LogLine, type SourcedLine } from '../web/src/log-lines.ts'

const line = (at: number, text: string, level: LogLine['level'] = 'info'): LogLine => ({ at, level, text })
const of = (source: string, ...lines: LogLine[]): SourcedLine[] => lines.map((l) => ({ ...l, source }))
const told = (lines: SourcedLine[]) => foldLines(lines).map((r) => `${r.at} ${r.lines.length > 1 ? `x${r.lines.length} ` : ''}${r.text}${r.range ? ` (${r.range})` : ''}`)

test('newer lines go after the ones held; the same answer again changes nothing', () => {
  const held = [line(1, 'a'), line(2, 'b'), line(3, 'c')]
  expect(joinLines(held, [line(2, 'b'), line(3, 'c')])).toBe(held)
  expect(joinLines(held, [line(2, 'b'), line(3, 'c'), line(4, 'd')])).toEqual([...held, line(4, 'd')])
  expect(joinLines([], held)).toBe(held)
  // The same words at the same moment, twice: the second is not lost.
  const twice = [line(1, 'a'), line(1, 'a')]
  expect(joinLines(twice, [line(1, 'a'), line(1, 'a'), line(1, 'a')])).toHaveLength(3)
  // Only so many are held.
  expect(joinLines(held, [line(3, 'c'), line(4, 'd')], 2)).toEqual([line(3, 'c'), line(4, 'd')])
})

test('after a gap the list starts over: no line follows one it did not', () => {
  expect(joinLines([line(1, 'a'), line(2, 'b')], [line(8, 'h'), line(9, 'i')])).toEqual([line(8, 'h'), line(9, 'i')])
  // An empty answer (the log was just turned over) is what the machine has now.
  expect(joinLines([line(1, 'a')], [])).toEqual([])
})

test('what repeats with other numbers is one row, where it was last said', () => {
  expect(told(of('attic', line(1, 'event came late, 180 ms'), line(2, 'limits read'), line(3, 'event came late, 412 ms'), line(4, 'event came late, 205 ms'), line(5, 'limits read'), line(6, 'limits read'))))
    .toEqual(['4 x3 event came late, 205 ms (180 to 412 ms)', '6 x3 limits read'])
  // Ids are not told as a range.
  expect(told(of('attic', line(1, 'run 123456789012345678 began'), line(2, 'run 123456789012345679 began'), line(3, 'run 123456789012345670 began')))).toEqual(['3 x3 run 123456789012345670 began'])
})

test('a new problem keeps what repeated before it apart from what repeats after it', () => {
  const get = (at: number) => line(at, `GET /products 200 in ${30 + at} ms`)
  expect(told(of('shop', get(1), get(2), get(3), line(4, 'connect ECONNREFUSED', 'error'), line(5, 'listening on :8787'), get(6), get(7))))
    .toEqual(['3 x3 GET /products 200 in 33 ms (31 to 33 ms)', '4 connect ECONNREFUSED', '5 listening on :8787', '7 x2 GET /products 200 in 37 ms (36 to 37 ms)'])
})

test('a warning and an ordinary line with the same words stay apart, and so do two machines', () => {
  expect(told([...of('attic', line(1, 'slow'), line(2, 'slow', 'warn')), ...of('studio', line(3, 'slow'))])).toEqual(['1 slow', '2 slow', '3 slow'])
  // One machine's news does not part another's repeats.
  expect(told([...of('attic', line(1, 'tick')), ...of('studio', line(2, 'started')), ...of('attic', line(3, 'tick'), line(4, 'tick'))])).toEqual(['2 started', '4 x3 tick'])
})

test('several logs are one by time, each in its own order', () => {
  expect(mergeLogs([{ machine: 'attic', lines: [line(1, 'a'), line(5, 'b'), line(5, 'c')] }, { machine: 'studio', lines: null }, { machine: 'shed', lines: [line(3, 'x')] }]).map((l) => `${l.source} ${l.text}`)).toEqual(['attic a', 'shed x', 'attic b', 'attic c'])
})

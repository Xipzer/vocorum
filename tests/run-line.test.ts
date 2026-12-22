// The line "Studio is working · 2m 14s" tells the owner's record when it goes or begins again in the middle of a run (R099).
import { expect, test } from 'vitest'
import { LINE_STATES } from '../src/telemetry.ts'
import { LINE_FAULTS, onLineFault, RunLine, type LineFault } from '../web/src/run-line.ts'

const told = (story: (line: RunLine) => void) => {
  const all: LineFault[] = [], off = onLineFault((fault) => all.push(fault))
  story(new RunLine())
  off()
  return all
}
const ran = (line: RunLine, run: number | null, from: number, secs: number, elapsed = 0) => {
  for (let i = 0; i <= secs; i++) line.says(run, elapsed + i * 1000, from + i * 1000)
}

test('the hub keeps the same words as the page has', () => expect([...LINE_FAULTS]).toEqual([...LINE_STATES]))

test('a run from its start to its end, and the next one after it, say nothing', () => {
  expect(told((line) => { ran(line, 100, 0, 600); line.goes(600_000); ran(line, 200, 660_000, 30) })).toEqual([])
  // Sampled again, a time may fall by a moment.
  expect(told((line) => { ran(line, 100, 0, 60); line.says(100, 58_500, 61_000) })).toEqual([])
  // The phone lay in his pocket: the time has gone on.
  expect(told((line) => { ran(line, 100, 0, 60); line.says(100, 900_000, 61_000) })).toEqual([])
})

test('gone and there again within one run', () => {
  expect(told((line) => { ran(line, 100, 0, 134); line.goes(134_000); line.says(100, 141_000, 141_000) })).toEqual([{ s: 'back', ms: 7000, c: 134 }])
  // However long, where the hub named the run.
  expect(told((line) => { ran(line, 100, 0, 10); line.goes(10_000); line.says(100, 910_000, 910_000) })).toEqual([{ s: 'back', ms: 900_000, c: 10 }])
  // A run without a name is taken for the same one for two minutes.
  expect(told((line) => { ran(line, null, 0, 40); line.goes(40_000); line.says(null, 0, 58_000) })).toEqual([{ s: 'back', ms: 18_000, c: 40 }])
  expect(told((line) => { ran(line, null, 0, 40); line.goes(40_000); line.says(null, 0, 400_000) })).toEqual([])
})

test('its time begins anew while it stands', () => {
  expect(told((line) => { ran(line, 100, 0, 134); line.says(100, 0, 135_000) })).toEqual([{ s: 'again', ms: 134_000, c: 134 }])
  expect(told((line) => { ran(line, null, 0, 90); line.says(100, 5000, 91_000) })).toEqual([{ s: 'again', ms: 85_000, c: 90 }])
  expect(told((line) => { ran(line, 100, 0, 90); line.says(200, 0, 91_000) })).toEqual([{ s: 'next', ms: 90_000, c: 90 }])
})

// A model as ONNX Runtime opens it makes a copy of all its weights: a gigabyte for the hearing. Beside a model stands a
// small twin of it that says of each large weight where it lies in the model's own file ("external data"). Its weights are
// then read from there as they are used, and the system takes that memory back by itself when somebody needs it.

import fs from 'node:fs'
import path from 'node:path'
import { writeWhole } from '../whole-file.ts'

const LEAST = 1024
type Field = { no: number; start: number; from: number; to: number }

const number = (value: number): Buffer => {
  const out: number[] = []
  for (; value > 127; value = Math.floor(value / 128)) out.push((value % 128) | 128)
  return Buffer.from([...out, value])
}
const field = (no: number, bytes: Buffer) => Buffer.concat([number(no * 8 + 2), number(bytes.length), bytes])

function twin(fd: number, name: string): Buffer {
  const size = fs.fstatSync(fd).size
  const read = (from: number, to: number) => {
    const bytes = Buffer.alloc(Math.min(to, size) - from)
    if (fs.readSync(fd, bytes, 0, bytes.length, from) !== bytes.length) throw new Error('it is shorter than it says')
    return bytes
  }
  // The fields of one message of the format (protobuf), without reading what they hold.
  function* fields(from: number, to: number): Generator<Field> {
    for (let at = from; at < to; ) {
      const head = read(at, at + 20)
      let i = 0
      const next = () => {
        let value = 0
        for (let times = 1; ; times *= 128) {
          const byte = head[i++]
          if (byte === undefined) throw new Error('it is not a model')
          value += (byte & 127) * times
          if (byte < 128) return value
        }
      }
      const tag = next(), wire = tag % 8, start = at
      const long = wire === 2 ? next() : wire === 0 ? (next(), 0) : wire === 1 ? 8 : wire === 5 ? 4 : NaN
      at += i + long
      if (!(at <= to)) throw new Error('it is not a model')
      yield { no: Math.floor(tag / 8), start, from: at - long, to: at }
    }
  }
  const says = (key: string, value: string) => field(13, Buffer.concat([field(1, Buffer.from(key)), field(2, Buffer.from(value))]))
  // ModelProto.graph = 7, GraphProto.initializer = 5, TensorProto.raw_data = 9, external_data = 13, data_location = 14.
  const weight = ({ from, to }: Field) => {
    const all = [...fields(from, to)], large = all.find((f) => f.no === 9 && f.to - f.from >= LEAST)
    if (!large) return field(5, read(from, to))
    // Said last: a field that comes twice holds what it said last, and some models say "in here" (data_location 0) too.
    return field(5, Buffer.concat([...all.filter((f) => f !== large).map((f) => read(f.start, f.to)), says('location', name), says('offset', String(large.from)), says('length', String(large.to - large.from)), number(14 * 8), number(1)]))
  }
  const graph = ({ from, to }: Field) => field(7, Buffer.concat([...fields(from, to)].map((f) => (f.no === 5 ? weight(f) : read(f.start, f.to)))))
  return Buffer.concat([...fields(0, size)].map((f) => (f.no === 7 ? graph(f) : read(f.start, f.to))))
}

/** The twin of this model, made where there is none yet or the model is another one now. Where it cannot be made (a full
 *  disk), the model itself, which only takes more memory. */
export function aside(model: string, say: (line: string) => void = () => {}): string {
  const to = `${model}.aside`
  try {
    const its = fs.statSync(to, { throwIfNoEntry: false })
    if (its && its.mtimeMs >= fs.statSync(model).mtimeMs) return to
    const fd = fs.openSync(model, 'r')
    try {
      writeWhole(to, twin(fd, path.basename(model)))
    } finally {
      fs.closeSync(fd)
    }
    return to
  } catch (error) {
    say(`talk: ${path.basename(model)} is read into the memory whole: ${(error as Error).message}`)
    return model
  }
}

/** Opened by its twin. One that does not open goes, and is made anew the next time. (talk-programs/voice.mjs does the same.) */
export async function openAside<T>(model: string, open: (file: string) => Promise<T>): Promise<T> {
  const by = aside(model)
  if (by === model) return open(model)
  return open(by).catch(() => {
    fs.rmSync(by, { force: true })
    return open(model)
  })
}

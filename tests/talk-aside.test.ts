// The twin of a model, whose large weights stay in the model's own file (src/talk/aside.ts).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { aside, openAside } from '../src/talk/aside.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aside-')), model = path.join(dir, 'model.onnx')
afterAll(() => fs.rmSync(dir, { recursive: true }))

const number = (n: number) => { const out = []; for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128); return Buffer.from([...out, n]) }
const field = (no: number, bytes: Buffer | string) => Buffer.concat([number(no * 8 + 2), number(bytes.length), Buffer.from(bytes)])
const whole = (no: number, n: number) => Buffer.concat([number(no * 8), number(n)])
const tensor = (name: string, raw: Buffer) => field(5, Buffer.concat([whole(1, raw.length), whole(2, 2), field(8, name), field(9, raw), whole(14, 0)]))
const large = Buffer.alloc(300_000, 7), small = Buffer.from('small')
const made = (first = large) => Buffer.concat([whole(1, 8), field(7, Buffer.concat([field(1, 'a node'), tensor('large', first), tensor('small', small), field(11, 'its input')])), field(8, 'opset')])

test('a large weight is named by its place in the model, all else is as it was', () => {
  fs.writeFileSync(model, made())
  const to = aside(model)
  expect(to).toBe(`${model}.aside`)
  const says = (key: string, value: string) => field(13, Buffer.concat([field(1, key), field(2, value)]))
  const at = fs.readFileSync(model).indexOf(large)
  const named = field(5, Buffer.concat([whole(1, large.length), whole(2, 2), field(8, 'large'), whole(14, 0), says('location', 'model.onnx'), says('offset', String(at)), says('length', '300000'), whole(14, 1)]))
  expect(fs.readFileSync(to).equals(Buffer.concat([whole(1, 8), field(7, Buffer.concat([field(1, 'a node'), named, tensor('small', small), field(11, 'its input')])), field(8, 'opset')]))).toBe(true)
  expect(fs.readdirSync(dir).sort()).toEqual(['model.onnx', 'model.onnx.aside'])
})

test('it is made once, and anew for another model', () => {
  const to = aside(model), { mtimeMs } = fs.statSync(to)
  expect([aside(model), fs.statSync(to).mtimeMs]).toEqual([to, mtimeMs])
  fs.writeFileSync(model, made(Buffer.alloc(200_000, 8)))
  fs.utimesSync(model, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
  aside(model)
  expect(fs.readFileSync(to, 'latin1')).toContain('200000')
})

test('where it cannot be made the model itself is used, and nothing is left behind', () => {
  const said: string[] = [], bad = path.join(dir, 'bad.onnx')
  for (const bytes of [made().subarray(0, 100_000), Buffer.from('<html>no model</html>')]) {
    fs.writeFileSync(bad, bytes)
    expect(aside(bad, (line) => said.push(line))).toBe(bad)
  }
  expect(said).toHaveLength(2)
  expect(fs.readdirSync(dir).filter((name) => name.startsWith('bad'))).toEqual(['bad.onnx'])
})

test('a twin that does not open goes, and the model itself is opened; the next time it is made anew', async () => {
  fs.writeFileSync(model, made())
  const to = aside(model), opened: string[] = []
  // What a power cut can leave, newer than the model.
  fs.writeFileSync(to, '')
  const open = async (file: string) => { opened.push(path.basename(file)); if (!fs.statSync(file).size) throw new Error('no graph in it'); return file }
  expect(await openAside(model, open)).toBe(model)
  expect(await openAside(model, open)).toBe(to)
  expect(opened).toEqual(['model.onnx.aside', 'model.onnx', 'model.onnx.aside'])
  await expect(openAside(path.join(dir, 'none.onnx'), async () => { throw new Error('there is none') })).rejects.toThrow('there is none')
})

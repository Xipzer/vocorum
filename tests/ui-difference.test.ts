// What makes a file of the app's page from the one before it (src/ui-difference.mjs), read here and by the app
// (apps/desktop/src-tauri/src/difference.rs), which holds itself against the same list of cases.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { difference, rebuild } from '../src/ui-difference.mjs'

const CASES = path.resolve(import.meta.dirname, 'fixtures/ui-difference.json')

const panel = (a: string, b: string, c: string) => `function open(${a},${b}){const ${c}=document.querySelector("#panel");return ${a}.width>${b}?${c}.append(${a}):${c}.remove()}\n`
const list = (a: string, b: string) => `export const rows=(${a},${b})=>${a}.filter(${b}=>${b}.shown&&!${b}.muted).map(${b}=>[${b}.id,${b}.name]);\n`
const words = 'const said={none:"Nothing here yet – écris le premier message",full:"The disk is full"};\n'
const pairs: Array<[string, string, string]> = [
  ['its names given anew', panel('e', 't', 'n') + list('e', 't') + words, panel('t', 'n', 'Xe') + list('n', 'r') + words],
  ['something put in, taken out and moved', words + panel('e', 't', 'n') + list('e', 't'), `"use strict";${list('e', 't')}const added="ça alors";${panel('e', 't', 'n').repeat(2)}`],
  ['nothing before', '', words],
  ['nothing after', words, ''],
  ['the same', words, words],
  ['nothing alike', 'a b c', 'ö!'],
]

test('the app’s list of cases is what is made today, and each comes back whole', () => {
  const made = pairs.map(([what, old, now]) => ({ what, old, now, difference: difference(Buffer.from(old), Buffer.from(now)).toString('base64') }))
  for (const { what, old, now, difference: of } of made) expect(rebuild(Buffer.from(old), Buffer.from(of, 'base64')).toString(), what).toBe(now)
  // The names alone cost next to nothing.
  expect(Buffer.from(made[0]!.difference, 'base64').length).toBeLessThan(made[0]!.now.length / 4)
  // To write it anew: VOCORUM_CASES=1. Apps that are out read what they were built to read: the old list must still pass there.
  if (process.env['VOCORUM_CASES']) fs.writeFileSync(CASES, `${JSON.stringify(made, null, 2)}\n`)
  expect(made).toEqual(JSON.parse(fs.readFileSync(CASES, 'utf8')))
})

test('whatever two files hold, the new one comes back', () => {
  let seed = 7
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  const bits = ['e', 't', 'Xe', 'a1', '$', 'width', 'document', '10px', '.', '(', ')', ' ', '\n', 'é', '"', '…']
  const some = (n: number) => Array.from({ length: n }, () => bits[random(bits.length)]!)
  for (let round = 0; round < 60; round++) {
    const old = some(random(3000)), now = [...old]
    for (let n = random(12); n--; ) now.splice(random(now.length + 1), random(200), ...some(random(60)))
    if (round % 3 === 0) now.push(...now.splice(0, random(1000)))
    const renamed = round % 2 ? now.map((bit) => (bit === 'e' ? 'Qz' : bit === 't' ? 'e' : bit)) : now
    const [a, b] = [old, renamed].map((all) => Buffer.from(all.join('')))
    expect(rebuild(a!, difference(a!, b!)).equals(b!), `round ${round}`).toBe(true)
  }
  const bytes = Buffer.from(Array.from({ length: 5000 }, () => random(256))), other = Buffer.concat([bytes.subarray(900), Buffer.from([0, 255, 128]), bytes.subarray(0, 1200)])
  expect(rebuild(bytes, difference(bytes, other)).equals(other)).toBe(true)
})

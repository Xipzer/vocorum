import crypto from 'node:crypto'
import fs from 'node:fs'
import { expect, test } from 'vitest'
import { encryptPayload } from '../src/push.ts'

// Alerts locked for a made-up device, opened by the iPhone app's own code on a Mac
// (apps/desktop/src-tauri/alerts/ios/Tests/main.swift). This side proves the hub still locks them the same way.
// LOCKED_ALERTS_WRITE=1 writes the file again after a wanted change.
const file = new URL('./locked-alerts.json', import.meta.url)
const b64u = (b: Buffer) => b.toString('base64url')
const made = (seed: string, bytes: number) => crypto.createHash('sha512').update(`vocorum locked alerts ${seed}`).digest().subarray(0, bytes)

type Words = { v: number; alert_id: string; kind: string; tag?: string; title: string; body: string; channel_id?: string; message_id?: string; url?: string; badge?: number; order?: number; sound?: string }
type Alone = { v: number; badge: number; order: number; read?: Record<string, string> }
type Case = { name: string; device: string; secret: string; message: string; words: Words | null; number: Alone | null }

function locked(name: string, text: string, words: Words | null, to = 'phone', keyOf = to, number: Alone | null = null): Case {
  const device = crypto.createECDH('prime256v1')
  device.setPrivateKey(made(`${to} key`, 32))
  const secret = made(`${to} secret`, 16)
  const message = encryptPayload(Buffer.from(text), { p256dh: b64u(device.getPublicKey()), auth: b64u(secret) }, { salt: made(`${name} salt`, 16), serverPrivateKey: made(`${name} hub`, 32) })
  return { name, device: b64u(made(`${keyOf} key`, 32)), secret: b64u(made(`${keyOf} secret`, 16)), message: b64u(message), words, number }
}

const mention: Words = { v: 1, alert_id: 'a1', kind: 'mention', tag: '1500000000000000001', title: 'Shop Backend Manager', body: 'The release is out. Shall I tell the others?', channel_id: '1500000000000000001', message_id: '1500000000000000002', badge: 3, order: 1766784000001, sound: 'default' }
const plain: Words = { v: 1, alert_id: 'a2', kind: 'message', title: 'Zoë 🌙', body: 'Größe “12”\nsecond line' }
const page: Words = { v: 1, alert_id: 'a3', kind: 'needs_you', tag: 'login:a3', title: 'Sign in to Claude again', body: 'sam@example.com has ended', channel_id: '', url: '/#/x/usage' }
const alone: Alone = { v: 1, badge: 0, order: 1766784000002, read: { '1500000000000000001': '1500000000000000002' } }
const cases = () => [
  locked('an alert with everything in it', JSON.stringify(mention), mention, 'phone', 'phone', { v: 1, badge: 3, order: 1766784000001 }),
  locked('an alert with only what it needs, other letters and a new line', JSON.stringify(plain), plain),
  locked('an alert filled up to a fixed size', JSON.stringify(mention).padEnd(2048), mention, 'phone', 'phone', { v: 1, badge: 3, order: 1766784000001 }),
  locked('one locked for the iPad stays shut on the phone', JSON.stringify(mention), null, 'pad', 'phone'),
  locked('a later version is not guessed at', JSON.stringify({ ...mention, v: 2 }), null),
  locked('words that are not an alert', 'hello', null),
  locked('an alert about a page and no chat', JSON.stringify(page), page),
  // As src/icon-number.ts says it, with an id for the hub's own list.
  locked('a red number alone, with what was read elsewhere', JSON.stringify({ alert_id: 'n1', ...alone }), null, 'phone', 'phone', alone),
]

test('the hub locks alerts as the iPhone app opens them', () => {
  if (process.env.LOCKED_ALERTS_WRITE === '1') fs.writeFileSync(file, `${JSON.stringify(cases(), null, 2)}\n`)
  expect(cases()).toEqual(JSON.parse(fs.readFileSync(file, 'utf8')))
})

test('nothing of the words is readable in what Apple carries', () => {
  for (const c of cases().slice(0, 4)) {
    const carried = Buffer.from(c.message, 'base64url').toString('latin1')
    for (const word of ['Shop', 'release', 'mention', '1500000000000000001', 'alert_id']) expect(carried).not.toContain(word)
  }
})

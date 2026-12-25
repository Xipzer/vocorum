// What the app pairs from when it scans a QR code: Add a device shows the hub's setup page address
// with the code and the hub's fingerprint in it; the app turns it into its own pairing link.

import { expect, test } from 'vitest'
import { canBeCode, hubAddressOf, pairLinkOf } from '../web/src/pair-link.ts'

const FP = 'ab'.repeat(32)

test('a setup page address from Add a device becomes the app pairing link', () => {
  const link = pairLinkOf(`http://100.64.1.2:47080/?code=ABC123&h=box.tail1.ts.net&p=47443&fp=${FP}`)
  expect(Object.fromEntries(new URL(link!).searchParams)).toEqual({ h: 'box.tail1.ts.net', a: '100.64.1.2', p: '47443', hp: '47080', fp: FP, c: 'ABC123' })
  expect(new URL(pairLinkOf(`http://[fd7a:115c:a1e0::1]:47080/?code=ABC123&h=x&p=1&fp=${FP}`)!).searchParams.get('a')).toBe('fd7a:115c:a1e0::1')
})

test('the app link passes through; anything else is not a pairing', () => {
  expect(pairLinkOf(' vocorum://pair?h=x&c=Y ')).toBe('vocorum://pair?h=x&c=Y')
  for (const text of ['https://example.com/?code=ABC123&h=x&p=1&fp=1', `http://10.0.0.2:47080/?code=ABC123&h=x&p=47443`, 'hello', '']) expect(pairLinkOf(text)).toBeNull()
})

test('an address is read alone, with a port, or out of a web address', () => {
  const read = (text: string) => { const at = hubAddressOf(text); return at && [at.host, at.port, at.web, at.code] }
  expect(read(' box ')).toEqual(['box', null, null, null])
  expect(read('203.0.113.7:48443')).toEqual(['203.0.113.7', '48443', null, null])
  expect(read('https://box.example.com:48443/#/c/1')).toEqual(['box.example.com', '48443', 'https', null])
  expect(read('HTTP://box.example.com:48080/?code=ABC123')).toEqual(['box.example.com', '48080', 'http', 'ABC123'])
  expect(read('https://box.example.com')).toEqual(['box.example.com', null, 'https', null])
  expect(read('2001:db8::1')).toEqual(['2001:db8::1', null, null, null])
  expect(read('[2001:db8::1]:48443')).toEqual(['2001:db8::1', '48443', null, null])
  for (const text of ['', 'see you at ten', 'box:99999', 'box:0', 'ftp://box', 'https://', 'sam@example.com']) expect(read(text)).toBeNull()
})

test('a code is letters and digits, however it is parted; an address or a sentence is none', () => {
  for (const text of ['ABC123', ' abc 123\n', 'ABC-123', 'ABCDE23456', 'ab']) expect(canBeCode(text)).toBe(true)
  for (const text of ['https://example.com', 'example.com', 'Here is the code for you', 'code: ABC123', '']) expect(canBeCode(text)).toBe(false)
})

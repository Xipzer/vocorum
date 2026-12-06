// What the app pairs from when it scans a QR code: Add a device shows the hub's setup page address
// with the code and the hub's fingerprint in it; the app turns it into its own pairing link.

import { expect, test } from 'vitest'
import { pairLinkOf } from '../web/src/pair-link.ts'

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

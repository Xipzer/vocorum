// A link to a chat or a message, from the hub or from Discord, is told from every other address.
import { expect, test } from 'vitest'
import { chatLink } from '../src/chat-link.ts'

test('an address of a chat or a message is known, from the hub or from Discord, and no other is', () => {
  expect(chatLink('https://hub.example.com/#/c/1200000000000000001')).toEqual({ channel: '1200000000000000001' })
  expect(chatLink('http://192.0.2.7:4100/#/c/1200000000000000001/1200000000000000002')).toEqual({ channel: '1200000000000000001', message: '1200000000000000002' })
  expect(chatLink('https://ptb.discord.com/channels/1100000000000000000/1200000000000000001/1200000000000000002')).toEqual({ channel: '1200000000000000001', message: '1200000000000000002' })
  for (const other of ['https://hub.example.com/#/settings', 'https://hub.example.com/#/c/new', 'https://hub.example.com/docs/#/c/1200000000000000001', 'https://hub.example.com/#/c/1200000000000000001?x=1',
    'https://hub.example.com/?to=/#/c/1200000000000000001', 'https://discord.com/channels/@me', 'javascript://x/#/c/1200000000000000001']) expect(chatLink(other), other).toBeNull()
})

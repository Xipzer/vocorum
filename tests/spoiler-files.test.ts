// Which files of a message a list may name (src/spoiler-files.ts): covered by their own mark, or by the component they stand in.
import { expect, test } from 'vitest'
import { listedFiles, spoilerFile } from '../src/spoiler-files.ts'
import { summary } from '../web/src/text.ts'

const file = (id: string, filename: string, more = {}) => ({ id, filename, url: `https://hub.test/attachments/${id}/${filename}?ex=1&hm=2`, proxy_url: `https://hub.test/attachments/${id}/${filename}`, size: 1, ...more })
const covered = (message: Parameters<typeof listedFiles>[0]) => listedFiles(message).filter(spoilerFile).map((a) => a.id)

test('a cover on a thumbnail, a gallery item, a file or a box around them covers the file in every list', () => {
  const attachments = [file('1', 'a.png'), file('2', 'b.png'), file('3', 'c.txt'), file('4', 'd.png'), file('5', 'e.txt'), file('6', 'f.png'), file('7', 'SPOILER_g.txt'), file('8', 'h.txt', { flags: 8 })]
  const components = [
    { type: 9, components: [{ type: 10, content: 'x' }], accessory: { type: 11, spoiler: true, media: { url: attachments[0]!.url } } },
    { type: 12, items: [{ spoiler: true, media: { url: 'attachment://b.png' } }, { media: { url: attachments[5]!.url } }] },
    // The address is signed again each time it is read: the file is the one of its id.
    { type: 13, spoiler: true, file: { url: 'https://hub.test/attachments/3/c.txt?ex=9&hm=9' } },
    { type: 17, spoiler: true, components: [{ type: 12, items: [{ media: { proxy_url: attachments[3]!.proxy_url } }] }, { type: 13, file: { url: attachments[4]!.url } }] },
  ]
  expect(covered({ attachments, components })).toEqual(['1', '2', '3', '4', '5', '7', '8'])
  // What the message holds is left as it is: its components draw their own covers.
  expect(attachments[0]).not.toHaveProperty('spoiler')
  // Covered in one place and open in another: covered.
  expect(covered({ attachments: [attachments[0]!], components: [{ type: 12, items: [{ media: { url: attachments[0]!.url } }, { spoiler: true, media: { url: attachments[0]!.url } }] }] })).toEqual(['1'])
  // Nothing covered: the very same files, not a copy.
  const open = { attachments: attachments.slice(0, 2), components: [{ type: 12, items: [{ media: { url: attachments[0]!.url } }] }] }
  expect(listedFiles(open)).toBe(open.attachments)
  expect(listedFiles({ attachments: null, components: 'x' })).toEqual([])
})

test("a reply's line about a message that is one covered file says Spoiler", () => {
  const a = file('3', 'zebra.txt')
  const message = { content: '', flags: 1 << 15, attachments: [a], components: [{ type: 13, spoiler: true, file: { url: a.url } }] }
  expect(summary(message as never)).toBe('Spoiler')
  expect(summary({ ...message, components: [{ type: 13, file: { url: a.url } }] } as never)).toBe('zebra.txt')
})

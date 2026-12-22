// The emoji of the picker, of `:` in the box and of a reaction's name (emoji.json), read once and only when wanted.
//   groups: Unicode's emoji-test.txt (https://unicode.org/Public/emoji/latest/emoji-test.txt), fully-qualified, no
//     skin-tone variants, only those with an image in web/public/emoji.
//   short: the names people already type from Discord, where Unicode's own is another ("party popper" is :tada:);
//     the first of each is the one shown.
// A file, not a module: WebKit never asks again for a module it once failed to load, so Retry would do nothing.
/// <reference path="./assets.d.ts" />
import listUrl from './emoji.json?url'

export type EmojiData = { groups: Array<{ name: string; emoji: Array<[emoji: string, name: string]> }>; short: Record<string, string> }
let read: Promise<EmojiData> | null = null
export const emojiData = () => (read ??= fetch(listUrl).then((r) => {
  if (!r.ok) throw new Error(`emoji.json: ${r.status}`)
  return r.json() as Promise<EmojiData>
}).catch((e: unknown) => {
  read = null
  throw e
}))

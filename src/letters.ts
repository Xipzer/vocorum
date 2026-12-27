// Words as somebody looks for them, which is not always as they are written. Most people leave out the accents of Latin letters
// and the vowels of Arabic and Hebrew. The marks of Thai and Hindi are part of the word, and stay.

const LEFT_OUT = /(?<!и)[\u0300-\u036f]|[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e8\u06ea-\u06ed]/g
// Letters that are no other letter with a mark, for the computer.
const PLAIN: Record<string, string> = { đ: 'd', ł: 'l', ø: 'o', ħ: 'h', ŧ: 't', ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe' }
// Something else than plain Latin, its accents, signs and emoji.
const OTHER = /[đłøħŧıßæœĐŁØĦŦÆŒ\u0300-\u1dff\u1f00-\u1fff\u3005-\u9fff\uf900-\ufaff\ufb1d-\ufdff\ufe70-\ufefc\uff10-\uffdc]|[\ud840-\ud8ff][\udc00-\udfff]/
/** The same letters for the hub's store (GLOB). */
export const OTHER_GLOB = '*[đłøħŧıßæœĐŁØĦŦÆŒ\u0300-\u1dff\u1f00-\u1fff\u3005-\u9fff\uf900-\ufaff\ufb1d-\ufdff\ufe70-\ufefc\uff10-\uffdc\u{20000}-\u{3ffff}]*'

/** A name or a word as it is typed: small letters, none of the marks that are left out. Compared with another made so. */
export function asTyped(text: string): string {
  const small = text.toLowerCase()
  return /^[\x00-\x7f]*$/.test(small) ? small : small.normalize('NFKD').replace(LEFT_OUT, '').replace(/[đłøħŧıßæœ]/g, (one) => PLAIN[one]!).normalize('NFC')
}

// Thai, Chinese and Japanese and their kin put no space between words.
const CLOSE = String.raw`(?=[\p{L}\p{N}])[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]`
const EACH = new RegExp(`${CLOSE}\\p{M}*`, 'gu')
export const closeWritten = (text: string) => new RegExp(CLOSE, 'u').test(text)
/** A letter, a mark or a digit that goes on with the name before it: not a sign of such a script, nor a Korean one, whose endings
 *  stand at a name. */
export const SAME_WORD = String.raw`(?!${CLOSE}|\p{Script=Hangul})[\p{L}\p{M}\p{N}_]`
/** What an @ or # behind it belongs to: an address, or a word like issue#12. No other letters: Arabic and Hebrew write their "and"
 *  and "to" at the next word. */
export const GOES_ON = String.raw`[\p{Script=Latin}\p{N}_]`
const TOUCHES = String.raw`(?:^|[\s(]|(?<=(?!${GOES_ON})[^\x00-\x7f]))`
/** Where a word can begin: at the start, after a space or `(`, and after a mark that needs no space (`，`). */
const BEGINS = String.raw`(?:^|[\s(]|(?<=[^\x00-\x7f\p{L}\p{M}\p{N}]))`
/** The @, # or : and what is typed behind it, up to the end. A : has to begin a word: `模型:opus` is no emoji. */
export const TYPED_NAME = new RegExp(String.raw`(?:${TOUCHES}([@#])([\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200c\u200d_.-]{0,32})|${BEGINS}:([\w.+-]{2,32}))$`, 'u')
/** The whole name of an emoji, up to the end. */
export const TYPED_EMOJI = new RegExp(String.raw`${TOUCHES}:([\w+-]{1,32}):$`, 'u')
/** A mention, one sign of such a script, or a word. */
export const WORDS = new RegExp(`<(?:@[!&]?|#)\\d+>|${CLOSE}\\p{M}*|(?:(?!${CLOSE})[\\p{L}\\p{N}_]|\\\\_)(?:(?!${CLOSE})[\\p{L}\\p{N}\\p{M}_]|\\\\_)*`, 'gu')

/** As the index of messages takes words in (FTS5, unicode61: a run of letters, and a mark ends it). Where no space parts the
 *  words each sign is one, and what is looked for are those beside each other. A mark that is part of a word becomes a letter
 *  of nobody's (private use), above `\ue000`, which stands for a spoiler (search.ts). */
export function asIndexed(text: string): string {
  if (!OTHER.test(text)) return text
  return asTyped(text).replace(EACH, ' $& ').replace(/\p{M}/gu, (mark) => {
    const at = mark.codePointAt(0)!
    return at >= 0x900 && at < 0x2000 ? String.fromCharCode(at - 0x900 + 0xe100) : ''
  })
}

// What a person counts as one sign is often more than one character: a letter with the marks over and under it, an emoji made
// of several. Cut inside it, what is left is another letter, another emoji, or none at all.
const segments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null
export const signsOf = (text: string) => segments ? [...segments.segment(text)].map((one) => one.segment) : [...text]

/** The first sign of a name, for a circle with no picture. */
export const firstSign = (name: string) => signsOf(name.trim().slice(0, 40))[0]?.toUpperCase() ?? ''

/** What fits in a length of `n`, cut between two signs. One sign that is longer than that (a letter under a hundred marks) is cut itself
 *  where `n` is a name's: a name never comes to nothing. */
export function cutTo(text: string, n: number): string {
  if (text.length <= n || /^[\x00-\x7f]*$/.test(text.slice(n - 1, n + 1))) return text.slice(0, n)
  let end = 0
  for (const one of signsOf(text.slice(0, n + 32))) { if (end + one.length > n) break; end += one.length }
  return text.slice(0, end || (n < 32 ? 0 : n))
}

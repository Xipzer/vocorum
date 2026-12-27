// Agents write a backtick for an apostrophe to get past the quotes of a shell (the shop`s page). In a chat that opens code,
// and the words up to the next backtick stand there in blue. Real code stays: a backtick that closes some, a fence, a run
// of several. Kimaki does the same to what goes through it; this is for what was written before, or by others.
const LIKELY = /[\p{L}\d]`(?:(?:s|t|re|ll|ve|d|m)(?![\p{L}\p{N}_`-])|(?<=s`)\s)/iu
// After a letter or a number, before an English ending and then nothing that goes on; or after the s of several (the shops` pages).
const ENDING = /^(?:s|t|re|ll|ve|d|m)(?![\p{L}\p{N}_`-])/u
const isApostrophe = (text: string, at: number) =>
  /[\p{L}\d]/u.test(text[at - 1] ?? '') && (ENDING.test(text.slice(at + 1, at + 5)) || (/s/i.test(text[at - 1]!) && /^\s/.test(text.slice(at + 1, at + 2))))

// Code never goes over an empty line, so one that is left open spoils its own paragraph alone.
function paragraph(text: string): string {
  if (!LIKELY.test(text)) return text
  let out = '', from = 0, open = false
  for (const { 0: run, index: at } of text.matchAll(/`+/g)) {
    if (at < from) continue
    if (run.length > 1) {
      // Several open what as many close.
      const close = open ? -1 : text.slice(at + run.length).search(new RegExp(`(?<!\`)${run}(?!\`)`))
      const end = close < 0 ? at + run.length : at + close + 2 * run.length
      out += text.slice(from, end)
      from = end
    } else if (!open && isApostrophe(text, at)) {
      out += `${text.slice(from, at)}'`
      from = at + 1
    } else open = !open
  }
  return out + text.slice(from)
}

export function apostrophes(text: string): string {
  if (!LIKELY.test(text)) return text
  const out: string[] = []
  let words: string[] = [], fence = ''
  const end = () => { if (words.length) out.push(paragraph(words.join('\n'))); words = [] }
  for (const line of text.split('\n')) {
    const mark = /^(?:-# |> ?|\s)*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence || mark || !line.trim()) { end(); out.push(line) } else words.push(line)
    if (!fence && mark && !line.slice(line.indexOf(mark) + mark.length).includes(mark)) fence = mark
    else if (fence && mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim().endsWith(mark)) fence = ''
  }
  end()
  return out.join('\n')
}

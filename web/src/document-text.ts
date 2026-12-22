// A Markdown file read as a document, not as a message. A message's line break is meant (Discord keeps it);
// a file's often is not: whoever wrote it broke its lines at a width, and drawn as they are they break
// again on a narrow screen, one long and one short in turn. Those are joined, as every Markdown reader does.
const MARK = /^\s*(?:$|[-*+] |\d+[.)] |#{1,6} |>|\||```|~~~|<|[┣■◼⨯⬥◆]|-# |([-*_])(?: *\1){2,} *$)/
const FENCE = /^\s*(```|~~~)/
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/
const LABEL = /^\s*(?:[-*+] |\d+[.)] )?\*\*[^*\n]+\*\*/

/** Whether the break after `line` only kept it within a width: a long line, whose next word had no more room. */
function wrapped(line: string, next: string) {
  if (line.length < 60 || line.length > 160 || / {2}$|\\$/.test(line)) return false
  if (LABEL.test(line) && LABEL.test(next)) return false
  return line.length + 1 + next.trimStart().split(' ', 1)[0]!.length > 76
}

export function documentText(source: string): string {
  const lines = source.replace(FRONT_MATTER, '').split(/\r?\n/)
  const out: string[] = []
  let fence = ''
  let last = ''
  for (const line of lines) {
    const mark = FENCE.exec(line)?.[1] ?? ''
    if (mark && (!fence || fence === mark)) fence = fence ? '' : mark
    else if (!fence && out.length) {
      const quoted = /^> ?(?!>)/.exec(last) && /^> ?(?!>)/.exec(line)
      const next = quoted ? line.slice(quoted[0].length) : line
      const open = quoted ? last.replace(/^> ?/, '') : last
      if (!MARK.test(next) && !/^\s*(?:#{1,6} |\||>|<|-# |```|~~~)/.test(open) && wrapped(last, next)) {
        out[out.length - 1] += ` ${next.trimStart()}`
        last = line
        continue
      }
    }
    out.push(line)
    last = line
  }
  return out.join('\n')
}

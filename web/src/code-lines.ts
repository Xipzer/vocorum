// The lines of a code file: which stand together in one part of it, and in a change which file and which of its lines each is.

export type DiffLine = { kind: 'file' | 'head' | 'hunk' | 'add' | 'del' | 'ctx'; /** Its number in the file: as it is now, and for a line taken out as it was. */ n?: number; /** For `file`. */ name?: string; add?: number; del?: number }

const bare = (name: string) => name.replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '').replace(/\t.*$/, '')

/** A change, line by line. The four lines git writes about each file become one: its name. */
export function diffLines(lines: readonly string[]): DiffLine[] {
  const out: DiffLine[] = []
  let file: DiffLine | null = null, was = 0, now = 0, left = [0, 0]
  for (const [i, line] of lines.entries()) {
    const within = left[0]! > 0 || left[1]! > 0
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      was = Number(hunk[1])
      now = Number(hunk[3])
      left = [Number(hunk[2] ?? 1), Number(hunk[4] ?? 1)]
      out.push({ kind: 'hunk' })
    } else if (/^diff --git /.test(line)) {
      left = [0, 0]
      file = { kind: 'file', name: bare(/ b\/(.*)$/.exec(line)?.[1] ?? line.slice(11)), add: 0, del: 0 }
      out.push(file)
    } else if (!within && /^--- /.test(line) && /^\+\+\+ /.test(lines[i + 1] ?? '')) {
      // Without git's own line: the pair is the file.
      const next = lines[i + 1]!.slice(4), name = bare(/^\/dev\/null/.test(next) ? line.slice(4) : next)
      if (file && !file.add && !file.del && out.at(-1)?.kind !== 'ctx') file.name = name, out.push({ kind: 'head' })
      else out.push((file = { kind: 'file', name, add: 0, del: 0 }))
    } else if (!within && file && /^(?:index |\+\+\+ |(?:new|deleted) file mode |(?:old|new) mode |similarity |rename |copy |Binary )/.test(line)) out.push({ kind: 'head' })
    else if (line.startsWith('\\ ')) out.push({ kind: 'ctx' }) // "\\ No newline at end of file": of git, not of the file.
    else {
      // A piece of a change with no head has no numbers.
      const kind = (within ? line.startsWith('+') : /^\+(?!\+\+ )/.test(line)) ? 'add' : (within ? line.startsWith('-') : /^-(?!-- )/.test(line)) ? 'del' : 'ctx'
      out.push({ kind, ...(within && kind !== 'del' && { n: now }), ...(within && kind === 'del' && { n: was }) })
      if (kind !== 'del') now++, left[1]!--
      if (kind !== 'add') was++, left[0]!--
      if (file && kind === 'add') file.add!++
      if (file && kind === 'del') file.del!++
    }
  }
  return out
}

const PART = 60, MOST = 100
/** Where its parts begin: each is coloured by itself, so one begins where no comment and no string is likely to be open. */
export function partsOf(lines: readonly string[], lang: string): number[] {
  const starts = [0]
  const plain = !lang || lang === 'log' || lang === 'diff'
  let fence = false
  for (const [i, line] of lines.entries()) {
    if (lang === 'md' && /^\s*(?:```|~~~)/.test(line)) { fence = !fence; continue }
    const long = i - starts.at(-1)!
    if (long >= PART && !fence && (plain || lang === 'md' || long >= MOST || /^[\w<@#"'{[]/.test(line))) starts.push(i)
  }
  return starts
}

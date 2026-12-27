import { inSentence } from './direction.ts'
// A background shell is named by its agent. One that got no name comes with its raw command for a name ("cd ~/code/map;
// sed -i 's/…"): the row says the short sense of it, what runs and in which folder. The command itself is in the opened row.

/** What only prepares the work, or keeps it company. */
const BESIDE = new Set(['cd', 'export', 'set', 'unset', 'source', '.', 'trap', 'true', ':', 'echo', 'printf', 'mkdir', 'sleep', 'wait', 'shopt', 'ulimit', 'pushd', 'popd', 'local', 'readonly', 'umask'])
/** Small steps, in plain words: named only where nothing larger runs. */
const SMALL = new Map(Object.entries({
  sed: 'Edit files', awk: 'Read files', cat: 'Read files', head: 'Read files', tail: 'Follow a file', less: 'Read files', jq: 'Read files', wc: 'Count', grep: 'Search files', rg: 'Search files', find: 'Find files', ls: 'List files',
  cp: 'Copy files', mv: 'Move files', rm: 'Delete files', ln: 'Link files', touch: 'Make files', tee: 'Write a file', chmod: 'Change files', kill: 'Wait for a process', pkill: 'Stop a process', test: 'Check', '[': 'Check', '[[': 'Check', date: 'Tell the time', xargs: 'Command',
}))
const LOOPS = new Set(['while', 'until', 'for', 'if', 'do', 'then', 'else', '{', '(', '!'])
/** They run what stands after them; the number is how many words of their own they take beside flags. */
const RUNNERS: Record<string, number> = { sudo: 0, nohup: 0, exec: 0, time: 0, command: 0, env: 0, nice: 0, ionice: 0, stdbuf: 0, setsid: 0, timeout: 1, caffeinate: 0, 'xvfb-run': 0, npx: 0, bunx: 0, uvx: 0 }
/** Flags of theirs with a value apart. */
const TAKES = new Set(['-n', '-c', '-k', '-s', '-u', '-g', '-p'])
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'fish', 'python', 'python3', 'node', 'bun', 'deno', 'tsx', 'ts-node', 'ruby', 'perl', 'php', 'pwsh', 'uv'])
const KNOWN = new Set([...BESIDE, ...SMALL.keys(), ...LOOPS, ...Object.keys(RUNNERS), ...INTERPRETERS, 'git', 'gh', 'npm', 'pnpm', 'yarn', 'cargo', 'go', 'make', 'cmake', 'ninja', 'docker', 'ssh', 'scp', 'rsync', 'curl', 'wget', 'ffmpeg', 'kimaki', 'systemctl', 'journalctl', 'xcodebuild', 'swift', 'pip', 'pip3', 'pytest', 'vitest', 'tsc'])

const base = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? path
const bare = (word: string) => word.replace(/^['"(]+|['")]+$/g, '')
const isFlag = (word: string) => /^[-+]/.test(word)
const isSetting = (word: string) => /^\w+=/.test(word)

/** Its words, quotes kept together, in the commands it is made of. A name cut in the middle of a quote ends there. */
function commands(line: string): string[][] {
  const out: string[][] = [[]]
  for (const [token] of line.matchAll(/(?:'[^']*(?:'|$)|"(?:\\.|[^"\\])*(?:"|$)|\\.|[^\s;&|'"\\])+|&&|\|\|?|[;&\n]/g)) {
    if (/^(?:&&|\|\|?|[;&\n])$/.test(token)) out.push([])
    else out.at(-1)!.push(token)
  }
  return out.filter((words) => words.length)
}

/** Whether an agent's name for a shell is only the command itself. */
export function isCommand(title: string) {
  const [first = ''] = title.trim().split(/\s+/)
  if (isSetting(first) || /^(?:~|\.{1,2})?\//.test(first)) return true
  if (!/^[a-z[({!.:]/.test(first)) return false
  // "make small copies" is a name, "make -j8" and "git fetch && make" are commands.
  return (KNOWN.has(first) && (/^(?:cd|export|source|sudo|nohup|timeout|nice|env)$/.test(first) || /\s-{1,2}[a-z]|[;&|$`~=]|\/\w|\.\w+(?:\s|$)|^\S+$/i.test(title))) || /^(?:(?:p?npm|yarn|bun) run|sleep \d+)\b/.test(title) || /\s(?:&&|\|\|?)\s|;\s|\$\(/.test(title)
}

/** What runs, in a word or two. */
function runs(words: string[]): string | null {
  const [program, ...rest] = words
  const name = base(program!)
  if (SMALL.has(name)) return SMALL.get(name)!
  const plain = rest.filter((w) => !isFlag(w) && !isSetting(w)).map(bare)
  if (INTERPRETERS.has(name)) {
    const script = plain.find((w) => /\.\w{1,4}$/.test(w) && !/\s/.test(w)) ?? (rest.some((w) => /^-\w*[ce]$/.test(w)) ? undefined : plain.find((w) => w !== 'run' && !/\s/.test(w)))
    return script ? base(script) : null
  }
  const sub = plain.find((w) => w !== 'run' && w !== 'exec' && /^[a-z][\w:.-]*$/i.test(w))
  return sub ? `${name} ${sub}` : name
}

/** The name of a background shell as its row says it. */
export function workName(title: string): string {
  if (!isCommand(title)) return title
  let folder = ''
  const does: Array<{ words: string[]; folder: string }> = []
  let waits = false
  for (let words of commands(title.trim())) {
    // Down to what is run: no loop's word, no setting, no runner before it.
    for (;;) {
      const first = words[0] && bare(words[0])
      if (!first) break
      if (first === 'while' || first === 'until') waits = true
      if (LOOPS.has(first) || isSetting(first)) { words = words.slice(first === 'for' ? words.length : 1); continue }
      const own = RUNNERS[base(first)]
      if (own === undefined) break
      words = words.slice(1)
      for (let left = own; words[0] && (isFlag(words[0]) || isSetting(words[0]) || left-- > 0);) words = words.slice(TAKES.has(words[0]) ? 2 : 1)
    }
    if (!words.length) continue
    const program = base(bare(words[0]!))
    if (program === 'cd' && words[1]) folder = /^(?:~|-|\.)?$/.test(bare(words[1])) ? '' : base(bare(words[1]))
    else if (!BESIDE.has(program) && !/^(?:done|fi|\}|\)|#)/.test(program)) does.push({ words, folder })
  }
  const main = does.find(({ words }) => !SMALL.has(base(words[0]!))) ?? does[0]
  const name = (main && runs(main.words)) ?? (waits ? 'Waiting' : 'Command')
  const where = main?.folder ?? folder
  return where && !/[$*]/.test(where) ? `${inSentence(name)} in ${inSentence(where)}` : name
}

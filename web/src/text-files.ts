// Which files are text, in which language, and their words: one answer for the card in the chat, the Workspace and its list.

const LANGUAGES: Record<string, string> = { txt: '', log: 'log', md: 'md', markdown: 'md', json: 'json', jsonl: 'json', ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', py: 'py', rs: 'rust', go: 'go', sh: 'sh', bash: 'sh', zsh: 'sh', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: '', conf: '', cfg: '', csv: '', tsv: '', sql: 'sql', css: 'css', html: 'html', xml: 'xml', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', java: 'java', kt: 'kotlin', rb: 'ruby', php: 'php', swift: 'swift', diff: 'diff', patch: 'diff', lua: 'lua', sol: 'solidity', env: '' }

const ending = (name: string) => /\.([a-z0-9]+)$/i.exec(name.split('?')[0]!)?.[1]?.toLowerCase() ?? ''
/** What its words are coloured as (highlight.tsx), by the ending of its name; '' for plain words. */
export const languageOf = (name: string) => LANGUAGES[ending(name)] ?? ''

// More than anybody reads, and more than a phone should hold: that is a file to save.
const MOST = 8_000_000
export const isText = (a: { filename: string; content_type?: string | null; size?: number }) =>
  (a.size ?? 0) <= MOST && (LANGUAGES[ending(a.filename)] !== undefined || /^text\/|json|javascript|typescript|xml$|yaml|toml/.test(a.content_type?.split(';')[0] ?? ''))

/** Said where a file is called a text and is none. */
export const NO_WORDS = 'This is not a text file.'
/** The words of a text file's bytes, its lines ended one way; null: it is none, whatever its name says. Windows also writes
 *  text in two bytes a letter, and says so in the first two. */
export function wordsOf(parts: Uint8Array[]): string | null {
  const [a, b] = parts[0] ?? []
  const words = new TextDecoder(a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : 'utf-8')
  const text = parts.map((part) => words.decode(part, { stream: true })).join('') + words.decode()
  return text.includes('\0') ? null : text.replace(/\r\n/g, '\n')
}

// A Board as an ordinary Markdown document: its own text as written, and each typed block as the
// list, table or code it says. What the Workspace shows of a Board (workspace-board.ts, document).

import { blockOf, readBoard, type AskState, type Block, type StepState } from './board-blocks.ts'

const STATE: Record<StepState, string> = { pending: 'Pending', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped' }
const ASK: Record<AskState, string> = { open: 'Open', doing: 'Doing', done: 'Done', 'waiting-you': 'Waiting on you', 'waiting-agent': 'Waiting on the agent', 'not-doing': 'Not doing' }
const CHANGE = { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed' } as const

// Words a block drew as they are: nothing in them is Markdown.
const plain = (text: string) => text.replace(/[\\`*_~|<>[\]#]/g, '\\$&')
const row = (cells: string[]) => `| ${cells.map((cell) => cell.replace(/(?<!\\)\|/g, '\\|') || ' ').join(' | ')} |`
const table = (head: string[], rows: string[][]) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n')
// A fence longer than any run of backticks inside it.
function code(text: string, language = '') {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${language}\n${text}\n${fence}`
}
function took(started?: string, ended?: string) {
  const s = started && ended ? Math.floor((Date.parse(ended) - Date.parse(started)) / 1000) : 0
  return !(s > 0) ? '' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`
}
const day = (at: string) => {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? at : `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}, ${date.toISOString().slice(11, 16)} UTC`
}
const lines = (add?: number, del?: number) => [add !== undefined && `+${add}`, del !== undefined && `-${del}`].filter(Boolean).join(' ')
const joined = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(', ')
// A file a block names is an attachment of the thread, which the Workspace lists by itself.
const attached = (file?: string) => file && `File in this thread: ${plain(file)}`

function words(block: Block, chosen?: string): string[] {
  switch (block.kind) {
    case 'step': return [`**${plain(block.label)}**: ${joined(STATE[block.state], block.tool && plain(block.tool), took(block.started, block.ended), block.detail)}`]
    case 'steps': return [block.items.map((s, i) => `${i + 1}. ${plain(s.label)}: ${joined(STATE[s.active && s.outcome === 'pending' ? 'running' : s.outcome], s.tool && plain(s.tool), took(s.started, s.ended))}`).join('\n')]
    case 'status': return [block.items.map((s) => `- **${plain(s.label)}**: ${s.value}`).join('\n')]
    case 'progress': return [block.items.map((p) => `- **${plain(p.label)}**: ${joined(`${p.value} of ${p.max}`, p.detail)}`).join('\n')]
    case 'files': return [table(['File', 'Change', 'Lines'], block.items.map((f) => [f.from ? `${plain(f.from)} to ${plain(f.path)}` : plain(f.path), CHANGE[f.change], lines(f.add, f.del)]))]
    case 'diff': return [`**${plain(block.path)}** ${lines(block.add, block.del)}`.trim(), block.summary ?? '', block.patch ? code(block.patch, 'diff') : '', attached(block.file) ?? '']
    case 'tests': return [
      `**Tests**: ${joined(`${block.passed} passed`, `${block.failed} failed`, block.skipped > 0 && `${block.skipped} skipped`, block.ms !== undefined && `${(block.ms / 1000).toFixed(1)}s`)}`,
      block.command ? code(block.command) : '',
      block.failures.map((f) => `- ${plain(f.name)}${f.message ? `: ${plain(f.message)}` : ''}`).join('\n'),
      attached(block.file) ?? '',
    ]
    case 'table': return [table(block.columns.map(plain), block.rows.map((cells) => block.columns.map((_, i) => String(cells[i] ?? ''))))]
    case 'chart': {
      const points = Math.max(...block.series.map((s) => s.values.length))
      const unit = block.unit ? plain(block.unit) : ''
      return [table(['', ...block.series.map((s) => plain(s.name))], Array.from({ length: points }, (_, i) => [plain(block.labels[i] ?? String(i + 1)), ...block.series.map((s) => (s.values[i] === undefined ? '' : `${s.values[i]}${unit}`))]))]
    }
    case 'image': return [plain(block.caption ?? block.alt), attached(block.file)!]
    case 'preview': return [`**${plain(block.title)}**${block.url ? ` <${block.url}>` : ''}`, block.note ?? '', ...block.shots.map((shot) => attached(shot)!)]
    case 'log': return [
      block.title ? `**${plain(block.title)}**` : '', code(block.lines.join('\n')),
      block.total !== undefined && block.total > block.lines.length ? `The last ${block.lines.length} of ${block.total} lines.` : '', attached(block.file) ?? '',
    ]
    case 'actions': return [block.prompt ?? '', block.options.map((o) => `- ${plain(o.label)}${o.id === chosen ? ' (chosen)' : ''}`).join('\n')]
    case 'requests': return block.items.flatMap((item) => [
      `> ${plain(item.words)}`, `${day(item.at)}\n${item.asks.map((ask) => `- **${ASK[ask.state]}**: ${plain(ask.text)}${ask.note ? ` (${ask.note})` : ''}`).join('\n')}`,
    ])
  }
}

/** `choices`: the option taken on an actions block, by the block's id. */
export function boardText(markdown: string, choices: Record<string, string> = {}): string {
  let out = '', apart = false
  for (const part of readBoard(markdown)) {
    const block = blockOf(part)
    const text = block ? [...words(block, block.id === undefined ? undefined : choices[block.id]), block.redacted ? '(Something secret was left out here.)' : ''].filter(Boolean).join('\n\n') : part.text
    // A blank line on both sides of a block; the document's own lines stay as they are.
    out += !out ? '' : (block || apart) && !/\n\s*$/.test(out) && !/^\s*(\n|$)/.test(text) ? '\n\n' : '\n'
    out += text
    apart = Boolean(block)
  }
  return out.trim()
}

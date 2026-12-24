// A text with JSON of many shapes in it (the typed blocks Boards had), masked as the hub masks text and
// decoded JSON (src/mask-secrets.ts): every kind of field a secret can stand in.
import { checkBlock, readBlock, splitBoard, type Block, type Parsed } from '../src/board-blocks.ts'
import { PEM, REDACTED, TooDeep, mask, maskJson } from '../src/mask-secrets.ts'

// A fence and the validated block as compact JSON.
export function blockText(block: Block) {
  const { kind, ...rest } = block
  return '```board:' + kind + '\n' + JSON.stringify(rest) + '\n```'
}

// One typed block. A key block is cut from the raw text first, since it can run across several
// strings (the lines of a log). Then the JSON is read and every decoded string masked, so a
// secret written with escapes or behind a diff mark is found, and the result validated. A
// block the masking changed is marked redacted. A block that does not validate stays text:
// `raw` is its JSON with the decoded strings masked, or, when it is not JSON at all, its text
// masked as text.
function cleanBlock(kind: string, body: string): { parsed: Parsed; raw: string } {
  const cut = body.replace(PEM, REDACTED)
  const read = readBlock(kind, cut)
  try {
    if ('value' in read) {
      const masked = maskJson(read.value, true) as Record<string, unknown>
      const changed = cut !== body || JSON.stringify(masked) !== JSON.stringify(read.value)
      const parsed = checkBlock(kind, changed ? { ...masked, redacted: true } : masked)
      if ('block' in parsed) return { parsed, raw: '' }
      return { parsed, raw: JSON.stringify(maskJson(read.value, false)) }
    }
    // An unknown kind, or too large: still JSON, perhaps.
    return { parsed: read, raw: JSON.stringify(maskJson(JSON.parse(cut), false)) }
  } catch (error) {
    if (!(error instanceof TooDeep) && !(error instanceof SyntaxError)) throw error
    return { parsed: 'value' in read ? { invalid: `The ${kind} block is nested too deeply` } : read, raw: mask(cut) }
  }
}

// Typed blocks are cleaned and stored in canonical form. A block that fails stays text,
// masked. Blocks are never a reason to refuse a publish. Which of the valid ones draw (forty,
// one per id) is decided when the board is read, by readBoard, here as in every client.
export function maskBlocks(markdown: string) {
  return splitBoard(markdown).map((segment) => {
    if (!segment.fence) return mask(segment.text)
    const { parsed, raw } = cleanBlock(segment.fence.kind, segment.fence.body)
    if ('block' in parsed) return blockText(parsed.block)
    return mask(segment.text.slice(0, segment.text.indexOf('\n'))) + '\n' + raw + '\n' + mask(segment.text.slice(segment.text.lastIndexOf('\n') + 1))
  }).join('\n')
}

// Whatever is drawn by a number, a share, a level, a count over time, says what it measures (data-measure), and so has that hue on
// every page (web/src/styles/68-measures.css), or stands here with the reason why not. And the hue is in that drawing alone, and flat.
// Read in the sources, and on the page (level-kit.ts).
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript-ast'

/** Classes of what is drawn by a number and has no measure, by the reason. */
export const NO_MEASURE: Record<string, string[]> = {
  'under way: the accent, and it ends green, red or amber': ['job-track', 'connect-progress', 'upload-bar', 'upload-progress', 'update-progress', 'send-ring', 'send-mark', 'stage-ring'],
  'his own days and hours, not how full something is: the accent': ['us-bar', 'tl-strip', 'tl-lane', 'tl-hours'],
  'a vote: the accent is the answer he gave': ['poll-answer'],
  'a voice: how loud it is, and how far it has played': ['voice-wave', 'rec-wave'],
  'the outline of what comes: grey': ['shape-to-come', 'skeleton-bar'],
  'a picture in Help: an example, nothing is measured': ['hs-bar', 'hs-bars'],
  'a drawing alone: what it stands in names the measure': ['db-spark'],
}

const SIZE = /^(?:width|height|left|right|top|bottom|inset|transform|clipPath|backgroundSize|--[\w-]+)$/
export function writtenLevels(text: string, file: string, none = NO_MEASURE): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), left = new Set(Object.values(none).flat())
  // What is drawn in a name of its own stands where that name is used.
  const out: Array<{ part: string; line: number }> = [], inside = new Set<string>()
  const children = (node: ts.Node) => { const all: ts.Node[] = []; ts.forEachChild(node, (one) => { all.push(one) }); return all }
  const made: Array<{ name: string; is: ts.Node; within: ts.Node }> = []
  const collect = (node: ts.Node, within: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) made.push({ name: node.name.text, is: node.initializer, within })
    if (ts.isFunctionDeclaration(node) && node.name && node.body) made.push({ name: node.name.text, is: node.body, within })
    children(node).forEach((one) => collect(one, ts.isFunctionLike(node) ? node : within))
  }
  collect(source, source)
  const found = (node: ts.Node, is: (one: ts.Node) => boolean): boolean => is(node) || children(node).some((one) => found(one, is))
  /** Written here, or in what a name here stands for. */
  const holds = (node: ts.Node, is: (one: ts.Node) => boolean) => found(node, (one) => is(one) || (ts.isIdentifier(one)
    && !!made.findLast(({ name, within }) => name === one.text && within.pos <= one.pos && one.end <= within.end && found(made.findLast((x) => x.name === name && x.within === within)!.is, is))))
  const share = (node: ts.Node) => (ts.isCallExpression(node) && node.expression.getText() === 'sized')
    || (ts.isPropertyAssignment(node) && SIZE.test(node.name.getText().replace(/['"]/g, '')) && holds(node.initializer, (one) => ts.isTemplateExpression(one) && one.templateSpans.some((span) => span.literal.text.startsWith('%'))))
  const read = (node: ts.Node, named: boolean, part: string) => {
    if (named && ts.isIdentifier(node)) inside.add(node.text)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) part = node.name.text
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
    if (tag) {
      const of = (name: string) => tag.attributes.properties.find((one): one is ts.JsxAttribute => ts.isJsxAttribute(one) && one.name.getText() === name)?.initializer
      const spread = tag.attributes.properties.filter(ts.isJsxSpreadAttribute)
      named ||= !!of('data-measure') || spread.some((one) => holds(one.expression, (x) => ts.isPropertyAssignment(x) && /data-measure/.test(x.name.getText()))) || (of('className')?.getText().split(/[^\w-]+/) ?? []).some((one) => left.has(one))
      const style = of('style'), dashes = of('strokeDasharray')
      if (!named && (/\b(?:meter|progressbar)\b/.test(of('role')?.getText() ?? '') || (style && holds(style, share)) || (dashes && found(dashes, ts.isTemplateExpression)) || (tag.tagName.getText() === 'polyline' && !ts.isStringLiteral(of('points') ?? tag))))
        out.push({ part, line: source.getLineAndCharacterOfPosition(tag.getStart()).line + 1 })
    }
    children(node).forEach((one) => read(one, named, part))
  }
  read(source, false, '')
  return out.filter(({ part }) => !inside.has(part)).map(({ line }) => `${file}:${line} is drawn by a number and does not say what it measures: data-measure, or a line with the reason in NO_MEASURE`)
}
/** Of all in a folder; Measure.tsx has the drawings alone. */
export const levelsIn = (dir: string, none = NO_MEASURE) => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && f !== 'Measure.tsx').sort()
  .flatMap((f) => writtenLevels(fs.readFileSync(path.join(dir, f), 'utf8'), f.split(path.sep).join('/'), none))

/** Where the sheets of a folder give the hue of a measure to more than a drawing: what is filled has the hue itself, the track or the
 *  room under it a breath of it. */
export const looseHues = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.css')).sort().flatMap((f) =>
  [...fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([\w-]+):\s*([^;{}]*var\(--(?:hue|measure-(?!wide\b)[a-z]+)\b[^;{}]*)/g)]
    .filter(([, of, is]) => !(of === '--hue' && /^var\(--measure-[a-z]+\)$/.test(is!.trim())) && !(/^(?:background|stroke|fill)$/.test(of!) && /^(?:var\(--hue\)|var\(--breath, var\(--hue\)\)|color-mix\(in srgb, (?:var\(--breath, )?var\(--hue\)\)? 17%, transparent\))$/.test(is!.trim())))
    .map(([, of, is]) => `${f.split(path.sep).join('/')}: ${of}: ${is!.trim()}`))

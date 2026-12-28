// The rule of stop-kit.ts read in the sources, for what no walk reaches: who writes a button that stops or ends something takes
// StopButton (web/src/StopButton.tsx), or its look for a word in a line, and says so of an action given to a row, a note or a menu.
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript-ast'

export const STOPS = /^(?:Stop|End|Disconnect)\b/
/** With a look of its own: on the red bar of a live shell, in a call or a talk, and a voice that is heard. A title in Help
 *  ("Stop it") stops nothing. */
export const ELSEWHERE = /\b(?:tm-end|leave|talk-[\w-]+|settings-radio-action|help-(?:row|hit))\b/

export function writtenStops(text: string, file: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), out: string[] = []
  const children = (node: ts.Node) => { const all: ts.Node[] = []; ts.forEachChild(node, (one) => { all.push(one) }); return all }
  // All it can say: the words in it, its name, and its sign ("stop").
  const says = (node: ts.Node): string[] => ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) ? [node.text.trim()]
    : ts.isJsxAttribute(node) && !/^(?:aria-label|icon|name)$/.test(node.name.getText()) ? [] : children(node).flatMap(says)
  const ends = (node?: ts.Node) => !!node && says(node).some((one) => STOPS.test(one) || one === 'stop')
  const wrong = (node: ts.Node, why: string) => out.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${why}`)
  const read = (node: ts.Node) => {
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null, is = tag?.tagName.getText()
    const of = (name: string) => tag?.attributes.properties.find((one): one is ts.JsxAttribute => ts.isJsxAttribute(one) && one.name.getText() === name)
    const look = of('className')?.getText() ?? ''
    if ((is === 'button' || is === 'PressButton') && ends(node) && !/\bsoft-danger\b/.test(look) && !ELSEWHERE.test(look)) wrong(node, 'draws a Stop of its own: take StopButton, or "soft-danger" for a word in a line')
    if (is === 'Confirm' && STOPS.test(says(of('action')?.initializer ?? node)[0] ?? '') && (of('title') ? !of('danger') : of('harmless'))) wrong(node, 'asks before something stops, and its answer is not red: danger')
    if (ts.isObjectLiteralExpression(node)) {
      const has = (name: string) => node.properties.find((one): one is ts.PropertyAssignment => ts.isPropertyAssignment(one) && one.name.getText() === name)
      const label = has('label')?.initializer
      if (label && STOPS.test(says(label)[0] ?? '') && !has('danger') && !has('red') && !has('tone') && !ends(has('icon'))) wrong(node, 'gives something that stops and does not say so: danger, red, or the sign "stop"')
    }
    children(node).forEach(read)
  }
  read(source)
  return out
}
export const writtenIn = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') || f.endsWith('.ts')).sort()
  .flatMap((f) => writtenStops(fs.readFileSync(path.join(dir, f), 'utf8'), f.split(path.sep).join('/')))

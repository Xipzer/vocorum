// What a button's colour says: green starts or confirms, the theme's accent sends a message or only leads on. The rule is read
// off the source; how it looks is measured in every theme, over every accent.

import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import ts from 'typescript-ast'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, message = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  message = (await f.demo.thread.send('The new palette is ready')).id
}, 120_000)
afterAll(async () => { await f?.stop() })

// The only buttons in the accent (`primary`). Whatever else starts, saves, adds or confirms something is `success`.
const ACCENT = [/^Send\b/, /^Ask the agent$/, /^(Done|Close)$/, /^(Open|Invite someone$)/, /^(Go to|View as)\b/, /^To the newest line$/]
// What a bot asked for, not a button of ours; and the shared Send, whose words are its caller's.
// Edit Profile goes to its page in Settings: on a phone it has the accent, as in Discord's app. So has the "Yes" that deletes
// a message there (Sheet.tsx, a question with a word of its own for "No").
const NOT_OURS = ['Profile.tsx buttons', 'components.tsx BUTTON_STYLES', 'NeedCard.tsx STYLE', 'Chat.tsx CLICKED_TONE', 'SendButton.tsx SendButton', 'Sheet.tsx look']

/** Every `primary` in the text of a source: where it stands, and what its button says. */
function accents(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), found: { at: string; where: string; says: string[] }[] = []
  // The words it begins with: of a choice each, and of what may be missing also what follows it.
  const opens = (node: ts.Node): string[] => {
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) { const words = node.text.replace(/\s+/g, ' ').trim(); return words ? [words] : [] }
    if (ts.isConditionalExpression(node)) return [...opens(node.whenTrue), ...opens(node.whenFalse)]
    if (ts.isBinaryExpression(node)) return opens(node.right)
    if (ts.isTemplateExpression(node)) return opens(node.head)
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return node.expression ? opens(node.expression) : []
    return ts.isJsxElement(node) || ts.isJsxFragment(node) ? first(node.children) : []
  }
  const first = (nodes: readonly ts.Node[]) => {
    const out: string[] = []
    for (const node of nodes) {
      const words = opens(node)
      out.push(...words)
      if (words.length && !(ts.isJsxExpression(node) && node.expression && ts.isBinaryExpression(node.expression))) break
    }
    return out
  }
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && /(?<!\.)\bprimary\b/.test(node.text)) { // Given to a button; `.primary` only looks for one.
      let button: ts.JsxOpeningLikeElement | undefined, name = ''
      for (let up = node.parent; up && !name; up = up.parent) {
        if (ts.isJsxOpeningLikeElement(up)) button ??= up
        if (ts.isVariableDeclaration(up) || ts.isFunctionDeclaration(up)) name = up.name?.getText() ?? ''
      }
      // What it is called, where that is said apart from its words.
      const called = button?.attributes.properties.find((a) => ts.isJsxAttribute(a) && /^(aria-label|verb)$/.test(a.name.getText())) as ts.JsxAttribute | undefined
      const says = called?.initializer ? opens(called.initializer) : button && ts.isJsxOpeningElement(button) ? first(button.parent.children) : []
      found.push({ at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, where: `${file} ${name}`, says })
    }
    node.forEachChild(visit)
  }
  visit(source)
  return found
}
const wrong = (file: string, text: string) => accents(file, text).filter((a) => !NOT_OURS.includes(a.where) && !(a.says.length && a.says.every((w) => ACCENT.some((ok) => ok.test(w))))).map((a) => `${a.at} ${a.says.join(' / ')}`)

test('a button that starts or confirms something is green: only sending, done, open and go to have the accent', () => {
  const root = path.resolve(import.meta.dirname, '../web/src'), all = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).sort()
  const read = all.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')] as const)
  expect(read.flatMap(([f, text]) => wrong(f, text)), 'give it `success`, or SendButton where it sends').toEqual([])
  // Each of the exceptions is still there.
  expect(NOT_OURS.filter((n) => !read.some(([f, text]) => accents(f, text).some((a) => a.where === n)))).toEqual([])
  // And the rule sees the ways it can be written.
  const says = (jsx: string) => wrong('New.tsx', `const New = () => ${jsx}`)
  for (const no of ['<button className="button primary">Create</button>', "<button className={`button ${bad ? 'danger' : 'primary'}`}>{action}</button>", '<PressButton className={`button primary${wide}`}><Waits on={busy}>Save</Waits></PressButton>', "<button className=\"button primary\">{again ? 'Try again' : 'Start'}</button>", "make('go', 'Approve', 'primary')"]) expect(says(no), no).toHaveLength(1)
  for (const yes of ['<button className="button primary">Done</button>', '<button className="button primary">Go to {name}</button>', '<button className="button success">Create</button>']) expect(says(yes), yes).toEqual([])
})

const wear = (p: Page, theme: string) => p.evaluate((theme) => { document.documentElement.dataset['theme'] = theme }, theme)
/** The button's ground, the one the token stands for, and how well its words read on it. */
const look = (button: Locator, token: string) => button.evaluate((el, token) => {
  el.style.transition = 'none'
  const probe = document.body.appendChild(document.createElement('i'))
  probe.style.background = `var(${token})`
  const ground = getComputedStyle(el).backgroundColor, want = getComputedStyle(probe).backgroundColor
  probe.remove()
  const light = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.map(Number).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
  const [hi, lo] = [light(ground), light(getComputedStyle(el).color)].sort((a, b) => b - a)
  return { ground, want, reads: (hi! + 0.05) / (lo! + 0.05) }
}, token)
const holds = async (button: Locator, token: string, where: string) => {
  const { ground, want, reads } = await look(button, token)
  expect.soft(ground, where).toBe(want)
  expect.soft(reads, `${where}: its words`).toBeGreaterThanOrEqual(4.5)
}
const THEMES = ['vocorum', 'light', 'ash', 'dark', 'onyx']

test.skipIf(!behaviour)('Create of a new server is green, as whatever else makes or confirms', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail').getByRole('button', { name: 'Add a Server' }).click()
    const create = p.getByRole('dialog', { name: 'Create Your Server' }).getByRole('button', { name: 'Create', exact: true })
    for (const theme of THEMES) { await wear(p, theme); await holds(create, '--success-button', theme) }
  } finally { await p.context().close() }
}, 60_000)

const forward = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator(`#m-${message}`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Forward' }).click()
  return p.getByRole('dialog', { name: 'Forward To' })
}
const shareTo = async (p: Page) => {
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.evaluate(async () => { await (await caches.open('vocorum-share')).put('/share/meta', Response.json({ id: 'one', text: 'Look at this', files: 0 })); location.hash = '#/share' })
  return p.getByRole('dialog', { name: 'Share to' })
}

for (const [name, open] of [['Forward', forward], ['Share to', shareTo]] as const)
  test.skipIf(!behaviour)(`${name}: Send has the accent of the message box's own Send`, async () => {
    for (const accent of [null, 'cyan', 'pink', 'green', 'violet', 'white', '#767676']) {
      const p = await f.page('desktop', accent ? { accentColour: accent } : {})
      try {
        const dialog = await open(p)
        await dialog.locator('[role=option], [role=radio]').first().click()
        const send = dialog.getByRole('button', { name: 'Send', exact: true })
        await expect.poll(() => send.isEnabled()).toBe(true)
        await dialog.getByRole('textbox').last().hover()
        for (const theme of THEMES) { await wear(p, theme); await holds(send, '--accent', `${accent ?? 'its own'}, ${theme}`) }
      } finally { await p.context().close() }
    }
  }, 180_000)

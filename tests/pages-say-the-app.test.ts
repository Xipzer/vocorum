// What the public pages name is what is there: a button, page or setting by the app's own word for it, a
// command by the hub's own help, a link to a page and heading that exist.
//
// How a page writes it: a name of the app stands in bold, its place in the app as **Settings, Devices, Add a device**.
// Bold that ends with . : , ? is a heading or a sentence, and so is what starts a line in the pages for agents.
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript-ast'
import { expect, test } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const under = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? under(`${dir}/${e.name}`) : [`${dir}/${e.name}`])

// The pages somebody reads who has Vocorum, or wants it. The rest of docs/ are contracts between programs.
const PAGES = ['README.md', 'AGENTS.md', '.agents/skills/vocorum-install/SKILL.md', '.agents/skills/vocorum-security/SKILL.md',
  ...['try-it', 'install', 'daily-use', 'security-levels', 'talk', 'migrate-from-discord', 'communities', 'discord-copy',
    'recovery', 'leaving', 'contacts', 'update-with-an-agent'].map((name) => `docs/${name}.md`)]

// Words of somebody else's screen that a page tells a person to press.
const ELSEWHERE = new Set(['Message Content', 'Server Members'])

const plain = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Every text the app's own code holds, whole, and what the hub gives it to show. */
function appWords(): Set<string> {
  const words = new Set<string>()
  const add = (text: string) => words.add(plain(text).replace(/’/g, "'").replace(/…$/, ''))
  for (const file of [...under('web/src'), 'src/setup-health.ts', 'src/talk/voices.ts'].filter((f) => /\.tsx?$/.test(f))) {
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node)) add(node.text)
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  }
  return words
}

const code = /```[\s\S]*?```/g
const prose = (page: string) => read(page).replace(/^---\n[\s\S]*?\n---\n/, '').replace(code, '')

/** The names of the app a page holds. */
function names(text: string, forAgents = false): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/\*\*([^*]+?)\*\*/g)) {
    const name = plain(m[1]!), before = text.slice(0, m.index).split('\n').pop()!, after = text.slice(m.index + m[0].length)
    const starts = /^(\s*>?\s*([-*]|\d+\.)?\s*|\|(.*\|)?\s*)$/.test(before)
    if (/[.:,?!]$/.test(name) || (starts && (forAgents || /^( \(\w+\))?:/.test(after)))) continue
    out.push(name)
  }
  return out
}

/** Every command the hub's help names, `bots add|list` as `bots add` and `bots list`. */
function commands(): Set<string> {
  const out = new Set<string>()
  const help = `${read('src/cli.ts')}\n${read('src/onboard-cli.ts')}`
  for (const m of help.matchAll(/(?:vocorum |^ {2})([a-z][a-z-]+)(?: \[?([a-z][a-z|-]+)\]?(?=[\s`'"\],)]|$))?/gm)) {
    out.add(m[1]!)
    for (const sub of m[2]?.split('|') ?? []) out.add(`${m[1]} ${sub}`)
  }
  return out
}

test('a button, page or setting named in a public page has that name in the app', () => {
  const app = appWords(), wrong: string[] = []
  for (const page of PAGES) for (const name of names(prose(page), !/^(docs|README)/.test(page))) {
    if (ELSEWHERE.has(name) || app.has(name)) continue
    const parts = name.split(/, | > /)
    if (parts.length < 2 || !parts.every((part) => app.has(part) || part === 'Settings')) wrong.push(`${page}: ${name}`)
  }
  expect(wrong).toEqual([])
})

test("a page of the app's settings is written as such a name too, so that it is looked at", () => {
  const ours = new Set([...(read('web/src/Settings.tsx') + read('web/src/settings-words.ts')).matchAll(/\{ id: '[a-z-]+', label: '([^']+)', icon: /g)].map((m) => m[1]!)), wrong: string[] = []
  expect(ours).toContain('Setup and health')
  for (const page of PAGES) for (const m of prose(page).replace(/\*\*[^*]+\*\*/g, '').matchAll(/(Discord\W{1,3})?\bSettings(?:, | > )(?:under )?([A-Z][^,.;:)|]+)/g)) {
    if (!m[1] && ours.has(plain(m[2]!))) wrong.push(`${page}: ${m[0]}`)
  }
  expect(wrong).toEqual([])
})

test('a command in a public page is one the hub has', () => {
  const has = commands(), source = under('src').filter((f) => f.endsWith('.ts')).map(read).join('\n'), wrong: string[] = []
  for (const page of PAGES) {
    const lines = [...read(page).matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!).concat([...read(page).matchAll(code)].flatMap((m) => m[0].split('\n').slice(1, -1)))
    for (const line of lines) for (const m of line.matchAll(/(?:^|\s|\()(?:vocorum|node bin[/\\]vocorum\.js) ([^#;&|)]+)/g)) {
      const [first, second] = m[1]!.trim().split(/\s+/)
      if (!/^[a-z][a-z-]*$/.test(first!)) continue
      if (!has.has(first!)) wrong.push(`${page}: vocorum ${first}`)
      // A word after it is a command only where the first has commands of its own, and takes no name.
      else if (second && !source.includes(`vocorum ${first} <`) && /^[a-z][a-z-]*$/.test(second) && [...has].some((c) => c.startsWith(`${first} `)) && !has.has(`${first} ${second}`)) wrong.push(`${page}: vocorum ${first} ${second}`)
      for (const [, option] of m[1]!.matchAll(/ --([a-z][a-z-]+)/g)) if (!source.includes(`'${option}'`) && !source.includes(`--${option}`)) wrong.push(`${page}: vocorum ${first} --${option}`)
    }
  }
  expect(wrong).toEqual([])
})

test('a link in a public page leads to a page and a heading that are there', () => {
  const wrong: string[] = []
  const anchors = (file: string) => new Set([...read(file).replace(code, '').matchAll(/^#+ (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-')))
  for (const page of PAGES) for (const m of read(page).replace(code, '').matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/.test(m[1]!)) continue
    const [file, anchor] = m[1]!.split('#'), to = file ? path.join(path.dirname(page), file) : page
    if (!fs.existsSync(path.join(ROOT, to))) wrong.push(`${page}: ${m[1]}`)
    else if (anchor && !anchors(to).has(anchor)) wrong.push(`${page}: ${m[1]}`)
  }
  expect(wrong).toEqual([])
})

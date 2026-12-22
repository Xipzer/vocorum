// A Markdown file is read as a document (document-text.ts): lines its writer broke at a width are joined, a rule is
// a rule and #### a heading. A message stays as Discord draws it: every line break meant, --- three dashes.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { documentText } from '../web/src/document-text.ts'
import { Markdown } from '../web/src/markdown.tsx'

const ctx = { userName: () => null, channelName: () => null }
const html = (text: string, document = true) => renderToStaticMarkup(createElement(Markdown, { text, ctx, document }))
const long = 'The old pier has two hundred and twelve planks, and every one of them was'

test('a paragraph broken at a width is one paragraph; breaks that are meant stay', () => {
  expect(documentText(`${long}\ncounted twice.\n\nThen we went home.`)).toBe(`${long} counted twice.\n\nThen we went home.`)
  // Short lines, a hard break, labels and what starts something of its own.
  for (const kept of ['Dear Sam,\nthank you.', `${long}  \ncounted twice.`, `${long}\\\ncounted twice.`, `**Pier:** ${long}\n**Planks:** 212`, `${long}\n- counted twice`, `${long}\n## Counted twice`, `${long}\n| a | b |`, `${long}\n> counted twice`, `${long}\n---\ncounted twice`, `## ${long}\ncounted twice`, `| ${long} |\n| counted twice |`])
    expect(documentText(kept)).toBe(kept)
})

test('list items and quotes are joined in themselves; code never is', () => {
  expect(documentText(`- ${long}\n  counted twice.\n- And again.`)).toBe(`- ${long} counted twice.\n- And again.`)
  expect(documentText(`> ${long}\n> counted twice.\n> \n> Then home.`)).toBe(`> ${long} counted twice.\n> \n> Then home.`)
  const code = `\`\`\`\n${long}\ncounted twice\n\`\`\`\n${long}\ncounted twice`
  expect(documentText(code)).toBe(`\`\`\`\n${long}\ncounted twice\n\`\`\`\n${long} counted twice`)
})

test('front matter is not shown, a rule is drawn and small headings are headings, in a file only', () => {
  const text = '---\ntitle: Pier\n---\nOne\n\n---\n\nTwo\n\n#### Planks\n\nThree\n\n***'
  const out = html(text)
  expect(out).not.toContain('title: Pier')
  expect(out.match(/<hr /g)?.length).toBe(1)
  expect(out).toMatch(/<h3>.*Planks/)
  expect(html(text, false)).not.toMatch(/<hr |<h3>/)
  expect(html(`${long}\ncounted twice.`, false)).toContain(`${long}\ncounted twice.`)
})

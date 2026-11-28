// Board blocks draw inert: hostile text is escaped, links are https only and media come only
// from this thread's attachments, for every kind and for blocks that fall back to text.
import { expect, test } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BLOCK_KINDS, parseBlock, type Block } from '../src/board-blocks.ts'

const evil = '<script>alert(1)</script><img src=x onerror=alert(1)><iframe src="javascript:alert(1)"></iframe>[x](javascript:alert(1)) <a href="javascript:alert(1)">y</a> ![i](https://evil.example/p.png)'
const md = { userName: () => null, channelName: () => null } as never
const attachment = { id: '1', filename: 'shot.png', url: '/attachments/1/shot.png', proxy_url: '/attachments/1/shot.png', size: 1, width: 10, height: 10 }
const ctx = { md, file: (name: string) => (name === 'shot.png' ? attachment as never : undefined), showDiff: () => {}, choices: {}, choose: async () => {} }

function block(kind: string, value: unknown): Block {
  const r = parseBlock(kind, JSON.stringify(value))
  if (!('block' in r)) throw new Error(`${kind}: ${r.invalid}`)
  return r.block
}
const hostile: Record<string, unknown> = {
  step: { label: evil.slice(0, 120), detail: evil.slice(0, 200), tool: '<b>x</b>', started: '2026-11-28T10:00:00Z', state: 'done', ended: '2026-11-28T10:01:30Z' },
  steps: { items: [{ label: evil.slice(0, 120), tool: '<svg onload=alert(1)>', outcome: 'running', active: true }] },
  status: { items: [{ label: '<b>x</b>', value: evil.slice(0, 120), tone: 'bad' }] },
  progress: { items: [{ label: evil.slice(0, 80), value: 5, max: 3, detail: '<i>x</i>' }] },
  files: { items: [{ path: evil.slice(0, 240), change: 'R', from: '<script>' }] },
  diff: { path: '<script>alert(1)</script>', patch: `+${evil}\n-</code></pre><script>alert(1)</script>`, file: 'missing.patch', summary: evil.slice(0, 200) },
  tests: { passed: 1, failed: 1, command: evil.slice(0, 160), failures: [{ name: '<script>', message: evil.slice(0, 400) }], file: 'shot.png' },
  table: { columns: ['<script>'], rows: [[evil.slice(0, 160)], [42], [null]] },
  chart: { series: [{ name: '<script>', values: [1, -5, 1e12] }], labels: ['<b>', '</svg><script>'], unit: '<i>' },
  image: { file: 'shot.png', alt: '"><script>alert(1)</script>', caption: evil.slice(0, 160) },
  preview: { title: evil.slice(0, 120), url: 'https://example.com/"><script>', shots: ['shot.png', 'other.png'], note: evil.slice(0, 200) },
  log: { title: '<script>', lines: [evil.slice(0, 300), '\t</pre><script>alert(1)</script>'], total: 900, file: 'shot.png' },
  actions: { prompt: evil.slice(0, 200), options: [{ id: 'go', label: '<b>Go</b>', send: evil.slice(0, 500), style: 'danger' }] },
}

test('every kind renders hostile text inert', async () => {
  const { BoardBlock } = await import('../web/src/BoardBlocks.tsx')
  expect(Object.keys(hostile).sort()).toEqual([...BLOCK_KINDS].sort())
  for (const [kind, value] of Object.entries(hostile)) {
    const html = renderToStaticMarkup(createElement(BoardBlock, { block: { ...block(kind, value), redacted: true }, ctx }))
    expect(html, kind).not.toMatch(/<script|<iframe|<svg[^>]*onload|<img[^>]*onerror|<a [^>]*href="javascript:|<b>(x|Go)|<i>x|<object|<embed|<style/i)
    expect(html, kind).not.toMatch(/<[a-z][^>]*\son[a-z]+="/i)
    // Media come only from the thread's attachment; nothing remote is ever requested.
    for (const src of html.matchAll(/<img[^>]*src="([^"]*)"/g)) expect(src[1], kind).toBe('/attachments/1/shot.png')
    for (const href of html.matchAll(/href="([^"]*)"/g)) expect(href[1], kind).toMatch(/^(https:\/\/|\/attachments\/1\/)/)
    expect(html, kind).toContain('Redacted')
  }
})

test('the live step clock, the summary forms and actions: enabled with an id on the latest version, said once', async () => {
  const { BoardBlock } = await import('../web/src/BoardBlocks.tsx')
  const render = (kind: string, value: unknown) => renderToStaticMarkup(createElement(BoardBlock, { block: block(kind, value), ctx }))
  const started = new Date(Date.now() - 125_000).toISOString()
  expect(render('step', { label: 'Tests', started })).toMatch(/role="timer"[^>]*>2m 0[5-7]s</)
  expect(render('step', { label: 'Tests', state: 'done', started: '2026-11-28T10:00:00Z', ended: '2026-11-28T11:02:00Z' })).toContain('1h 02m')
  const diff = render('diff', { path: 'web/gen.ts', add: 1480, del: 12, file: 'gen.patch' })
  expect(diff).toContain('+1480'); expect(diff).toContain('gen.patch is not in this thread yet'); expect(diff).not.toContain('<pre')
  expect(render('log', { lines: ['a'], total: 5821 })).toContain('last 1 of 5,821 lines')
  const actions = render('actions', { options: [{ id: 'ship', label: 'Ship', send: 'Ship it' }] })
  expect(actions).toMatch(/<button[^>]*disabled=""[^>]*>Ship<\/button>/); expect(actions).toContain('has no id')
  const ready = render('actions', { id: 'ask', options: [{ id: 'ship', label: 'Ship', send: 'Ship it' }] })
  expect(ready).toMatch(/<button class="button"[^>]*>Ship<\/button>/); expect(ready).not.toContain('disabled')
  const older = renderToStaticMarkup(createElement(BoardBlock, { block: block('actions', { id: 'ask', options: [{ id: 'ship', label: 'Ship', send: 'x' }] }), ctx: { ...ctx, choose: undefined } }))
  expect(older).toContain('disabled'); expect(older).toContain('Choices go on the latest one')
  const said = renderToStaticMarkup(createElement(BoardBlock, { block: block('actions', { id: 'ask', options: [{ id: 'ship', label: 'Ship', send: 'x' }] }), ctx: { ...ctx, md: { userName: () => 'Sam', channelName: () => null } as never, choices: { ask: { option: 'ship', user_id: '1', at: '2026-11-28T10:00:00Z' } } } }))
  expect(said).toContain('Sam chose <b>Ship</b>'); expect(said).not.toContain('<button')
  const ask = block('actions', { id: 'ask', options: [{ id: 'ship', label: 'Ship', send: 'x' }] })
  const waiting = renderToStaticMarkup(createElement(BoardBlock, { block: ask, ctx: { ...ctx, pending: { ask: { option: 'ship', user_id: '1', at: '2026-11-28T10:00:00Z', state: 'waiting' as const } } } }))
  expect(waiting).toContain('Waiting for the agent…'); expect(waiting).toContain('<b>Ship</b>'); expect(waiting).not.toContain('<button')
  const failed = renderToStaticMarkup(createElement(BoardBlock, { block: ask, ctx: { ...ctx, pending: { ask: { option: 'ship', user_id: '1', at: '2026-11-28T10:00:00Z', state: 'failed' as const } } } }))
  expect(failed).toContain("The agent didn&#x27;t answer. Choose again."); expect(failed).toMatch(/<button class="button"[^>]*>Ship<\/button>/); expect(failed).not.toContain('disabled')
  expect(render('chart', { series: [{ name: 'a', values: Array(60).fill(1e12) }] }).match(/<rect/g)).toHaveLength(60)
})

test('a block that fails validation shows as escaped text through the Markdown renderer', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const text = '```board:preview\n{"title":"x","url":"javascript:alert(1)","html":"<script>alert(1)</script>"}\n```'
  expect('invalid' in parseBlock('preview', text.split('\n')[1]!)).toBe(true)
  const html = renderToStaticMarkup(createElement(Markdown, { text, ctx: md }))
  expect(html).not.toMatch(/<script|href="javascript:/); expect(html).toContain('&lt;script&gt;')
})

import { expect, test } from 'vitest'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { highlight } from '../web/src/highlight.tsx'

const html = (lang: string, code: string) => renderToStaticMarkup(createElement(Fragment, null, highlight(lang, code)))

test('typescript: keywords, strings, numbers, calls and comments get their classes; words inside identifiers do not', () => {
  const out = html('ts', "const important = load('x', 42) // note")
  expect(out).toContain('<span class="tk-kw">const</span>')
  expect(out).toContain('important')
  expect(out).not.toContain('<span class="tk-kw">import</span>')
  expect(out).toContain('<span class="tk-fn">load</span>')
  expect(out).toContain('<span class="tk-str">&#x27;x&#x27;</span>')
  expect(out).toContain('<span class="tk-num">42</span>')
  expect(out).toContain('<span class="tk-com">// note</span>')
})

test('shell: the command word is coloured, as Discord colours a shell line, and each flag in the attribute colour (beyond Discord); other arguments stay plain', () => {
  const out = html('bash', "opencode attach http://127.0.0.1:4096 --session ses_example --dir '/srv/my projects'")
  expect(out).toMatch(/^<span class="tk-fn">opencode<\/span> attach /)
  expect(out).toContain(' <span class="tk-attr">--session</span> ses_example <span class="tk-attr">--dir</span> <span class="tk-str">&#x27;/srv/my projects&#x27;</span>')
  const piped = html('sh', 'cat notes.txt | grep -i todo && ./run.sh --fast; FOO=1 node x.js # later\n$ npm install "left pad"\necho $(date +%s)')
  for (const word of ['cat', 'grep', './run.sh', 'npm', 'date']) expect(piped, word).toContain(`<span class="tk-fn">${word}</span>`)
  for (const flag of ['-i', '--fast']) expect(piped, flag).toContain(`<span class="tk-attr">${flag}</span>`)
  expect(piped).toContain('<span class="tk-kw">echo</span>')
  expect(piped).toContain('<span class="tk-com"># later</span>')
  expect(piped).toContain('<span class="tk-str">&quot;left pad&quot;</span>')
  for (const plain of ['notes.txt', 'todo', 'FOO', 'install']) expect(piped, plain).not.toMatch(new RegExp(`<span class="tk-(fn|attr)">${plain.replace(/[.-]/g, '\\$&')}</span>`))
  // A word with a dash inside is not a flag.
  expect(html('sh', 'git log --one-line x-y')).not.toContain('tk-attr">-y')
})

test('diff and ansi blocks colour like Discord', () => {
  expect(html('diff', '+added\n-removed\n context')).toMatch(/diff-add">\+added[\s\S]*diff-del">-removed/)
  expect(html('ansi', '\u001b[31mred\u001b[0m plain')).toContain('color:#dc322f')
})

test('unknown languages stay plain text', () => {
  expect(html('brainfuck', '+++')).toBe('+++')
})

test('agent prose: ids, paths, durations and key= are marked by kind', async () => {
  const { inline } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const out = renderToStaticMarkup(createElement(Fragment, null, inline('run finished in ses_1234567890abcdefFAKEid0000 after 13m 15s, 311213 tokens; wrote web/src/styles.css at commit 9f4ab0c, mode=fast', ctx)))
  expect(out).toContain('<span class="sem-id">ses_1234567890abcdefFAKEid0000</span>')
  expect(out).toContain('<span class="sem-num">13m 15s</span>')
  expect(out).toContain('<span class="sem-num">311213 tokens</span>')
  expect(out).toContain('<span class="sem-path">web/src/styles.css</span>')
  expect(out).toContain('<span class="sem-id">9f4ab0c</span>')
  expect(out).toContain('<span class="sem-key">mode=</span>')
})

test('status lines become one gutter column; tool rows keep their timing on the right', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const out = renderToStaticMarkup(createElement(Markdown, { ctx, text: ['💭 checking the logs', '🔧 `pnpm test` in web → 134 passed (694 ms)', '✅ build passed in 27.3s', '⛔ deploy cancelled', '✋ waiting for review'].join('\n') }))
  for (const tone of ['think', 'tool', 'ok', 'bad', 'info']) expect(out).toContain(`status-row ${tone}`)
  expect(out).toContain('<span class="status-time num">694 ms</span>')
})

test('markdown blocks: footers, raw callouts, mixed lists, jumbo emoji, mentions', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null, role: () => ({ name: 'mods', color: 0xff0000 }) } as never
  const out = (text: string) => renderToStaticMarkup(createElement(Markdown, { ctx, text }))
  expect(out('*proj ⋅ master ⋅ 7m 16s ⋅ 19% ⋅ model*')).toContain('meta-line')
  expect(out('-# *master ⋅ 2s ⋅ 3% ⋅ claude*')).toContain('meta-line')
  expect(out('*just italic*')).not.toContain('meta-line')
  // Bold inside italics closes on the italic's own star, not on the bold's.
  expect(out('*Renamed to **Ultra** in October.*')).toContain('<em>Renamed to <strong>Ultra</strong> in October.</em>')
  expect(out('*foo **bar***')).toContain('<em>foo <strong>bar</strong></em>')
  expect(out('2 * 3 * 4')).not.toContain('<em>')
  expect(out('<callout accent="#ef4444">\n## Title\nbody\n</callout>')).toContain('--bar:#ef4444')
  expect(out('- a\n1. b')).toMatch(/<ul>[\s\S]*<\/ul><ol/)
  expect(out('🎉🔥')).toContain('markdown jumbo')
  expect(out('🎉 ok')).not.toContain('jumbo')
  const m = out('<@&1> @everyone </model:2> <id:customize> me@here.com')
  expect(m).toContain('@mods')
  expect(m).toContain('@everyone')
  expect(m).toContain('/model')
  expect(m).toContain('Channels &amp; Roles')
  expect(m).not.toContain('>@here<')
})

test('numbered lists show the numbers typed, not a recount', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const values = (text: string) => [...renderToStaticMarkup(createElement(Markdown, { ctx, text })).matchAll(/<li[^>]*value="(\d+)"/g)].map((m) => Number(m[1]))
  const typed = [6, 7, 8, 9, 10, 11, 12, 13, 14, 18, 20]
  expect(values(typed.map((n) => `${n}. answer ${n}`).join('\n'))).toEqual(typed)
  expect(values('1. a\n3. b\n4. c')).toEqual([1, 3, 4])
  expect(values('1. a\n1. b\n1. c')).toEqual([1, 1, 1])
  expect(values('2. a\n  5. b\n  - c\n9. d')).toEqual([2, 5, 9])
})

test('kimaki tool lines and relays', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const out = renderToStaticMarkup(createElement(Markdown, { ctx, text: '┣ shell _Build the docs site_\n┣ general **Tidy the changelog** (background)' }))
  expect(out).toContain('<div class="subtext step-line tool-shell"><span class="step-glyph">┣ </span><span class="step-tool">shell</span> <em>Build the docs site</em></div>')
  expect(out.replace(/<[^>]+>/g, '')).toContain('┣ shell Build the docs site')
  expect(out).not.toContain('status-row')
  const commands = renderToStaticMarkup(createElement(Markdown, { ctx, text: '┣ shell _pnpm test --filter my_test_case_\n┣ shell `git status`' }))
  expect(commands).toContain('<code>pnpm test --filter my_test_case</code>')
  expect(commands).toContain('<code>git status</code>')
  const failed = renderToStaticMarkup(createElement(Markdown, { ctx, text: '-#  ⨯  shell _Run the map check_' }))
  expect(failed).toContain('<div class="subtext step-line tool-shell failed"><span class="step-glyph">⨯  </span><span class="step-tool">shell</span>')
  const relay = renderToStaticMarkup(createElement(Markdown, { ctx, text: 'Now the tools.\n-# » **CLI:** From the other thread\n-# - **Search is live**\n-# - more' }))
  expect(relay).toContain('class="relay"')
  expect(relay).toContain('CLI:')
})

test('pipe tables render as tables with numeric columns right-aligned', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const out = renderToStaticMarkup(createElement(Markdown, { ctx, text: '| Basket | Orders |\n|---|---|\n| 2 or more | 512 |\n| None | 6,204 |' }))
  expect(out).toContain('<table class="kv-table md-table">')
  expect(out).toMatch(/text-align:right" data-label="Orders"><span class="md-cell">512/)
})

test('the markdown table right-aligns number columns, and the author\'s markers win', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { ctx, text }))
  const table = html('| Measure | Burnt loaf | Wait |\n|---|---|---|\n| Week one | **2.5%** | **12.5 s** |\n| Old recipe, small | 15% | 20.5 s |')
  expect(table).toMatch(/<th scope="col" class="fit">Measure/)
  expect(table).toMatch(/<th scope="col" class="num fit" style="text-align:right">Burnt loaf/)
  expect(html('| Name | What changed for each of the services this week |\n|---|---|\n| a | b |')).toMatch(/<th scope="col">What changed/)
  expect(table).toMatch(/<td class="num" style="text-align:right" data-label="Burnt loaf"><span class="md-cell">(<span class="sem-num">)?15%/)
  expect(table).toMatch(/<tr><th scope="row" class="short"><span class="md-cell">Old /)
  const marked = html('| Name | Count | Score |\n|:---:|:---|---|\n| a | 1 | 2 |')
  expect(marked).toMatch(/<th scope="row" class="short" style="text-align:center"><span class="md-cell">a/)
  expect(marked).toMatch(/<td class="num" style="text-align:left" data-label="Count"><span class="md-cell">1</)
  expect(marked).toMatch(/<td class="num" style="text-align:right" data-label="Score"><span class="md-cell">2</)
  // Three or more columns may turn into cards in a narrow message; of two only a short table does.
  const pairs = (rows: number) => html(`| a | b |\n|---|---|${'\n| 1 | 2 |'.repeat(rows)}`)
  expect(marked).toContain('data-cards="nothing"')
  expect(table).toContain('data-cards="nothing"')
  expect(pairs(1)).toContain('data-cards="nothing"')
  expect(pairs(9)).not.toContain('data-cards')
})

test('markdown source keeps every character for copying and marks what it means', () => {
  const src = '# Title\n\nSome **bold**, *it*, `code` and [a link](https://x.y).\n- item\n> quote\n```ts\nconst a = 1\n```\n| a | b |\n|---|---|\n| 1 | 2 |'
  const out = html('md', src)
  expect(out.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')).toBe(src)
  expect(out).toContain('class="md-h md-h1"')
  expect(out).toContain('<span class="md-strong"><span class="md-mark">**</span>bold')
  expect(out).toContain('class="md-link">a link')
  expect(out).toContain('<span class="md-bullet">-</span>')
  expect(out).toContain('<span class="tk-kw">const</span>')
})

test('blank lines separate sections and keep a heading with its first paragraph or list', async () => {
  const { Markdown } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const out = (text: string) => renderToStaticMarkup(createElement(Markdown, { ctx, text }))
  expect(out('The draft now reads:\n\n> Dear Alex,\n> Kind regards')).toMatch(/paragraph[\s\S]*md-gap[\s\S]*<blockquote/)
  expect(out('Intro\n\n## Heading\n\nBody')).toMatch(/paragraph.*md-gap.*<h2>Heading<\/h2><div class="paragraph">Body/)
  expect(out('- One\n\n### Next\n\n- Two')).toMatch(/<\/ul>.*md-gap.*<h3>Next<\/h3><ul>/)
  expect(out('Intro\n# Heading\nBody')).not.toContain('md-gap')
  expect(out('# Heading\n\n\nBody').match(/md-gap/g)).toHaveLength(1)
  expect(out('one\n\ntwo')).not.toContain('md-gap')
  expect(out('```\ncode\n```\n\nafter')).toMatch(/codeblock[\s\S]*md-gap[\s\S]*after/)
})

test('files Discord deleted render as a tile and never load an empty url', async () => {
  const { Attachments } = await import('../web/src/Media.tsx')
  const out = renderToStaticMarkup(createElement(Attachments, { attachments: [
    { id: '1', filename: 'shot.png', size: 2048, url: '', proxy_url: '', content_type: 'image/png', missing: true },
    { id: '2', filename: 'notes.txt', size: 10, url: '', missing: true },
  ] }))
  expect(out).toContain('Image no longer available · 2')
  expect(out).toContain('File no longer available')
  expect(out).not.toMatch(/src=""|href=""/)
})

test('a dotted file name is one path token', async () => {
  const { inline } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  expect(renderToStaticMarkup(createElement(Fragment, null, inline('wrote cluster.test.ts and src/a.b.config.ts', ctx)))).toBe('wrote <span class="sem-path">cluster.test.ts</span> and <span class="sem-path">src/a.b.config.ts</span>')
})

test('words joined by slashes stay prose; only real paths get the path style', async () => {
  const { inline } = await import('../web/src/markdown.tsx')
  const ctx = { userName: () => null, channelName: () => null } as never
  const render = (text: string) => renderToStaticMarkup(createElement(Fragment, null, inline(text, ctx)))
  // The owner's own sentences: no part of them is a path.
  for (const prose of [
    'a few freezes/stalls/hitches whilst typing',
    'do you know why/when/how these occurred',
    'yes/no/maybe, and/or, he/she/they',
    'due 25/11/2026 at 24/7 pace',
    'see example.org/harbour/timetable and @scope/pkg/sub',
    'either /stalls/hitches or nothing...',
  ]) expect(render(prose)).not.toContain('sem-path')
  const path = (p: string) => `<span class="sem-path">${p}</span>`
  expect(render('open ./run.sh then ../notes and ~/code/kimaki')).toBe(`open ${path('./run.sh')} then ${path('../notes')} and ${path('~/code/kimaki')}`)
  expect(render('read /home/harbour/ledger and /var/log/')).toBe(`read ${path('/home/harbour/ledger')} and ${path('/var/log/')}`)
  expect(render('wrote /harbour/ledger.csv (see /client/auth/register)')).toBe(`wrote ${path('/harbour/ledger.csv')} (see ${path('/client/auth/register')})`)
  expect(render('edited why/when/how.md and web/src/styles.css')).toBe(`edited ${path('why/when/how.md')} and ${path('web/src/styles.css')}`)
})

// A file a message carries as an attachment is shown once: where its gallery entry or File component puts it.
test('a File component or gallery entry for an attached file shows it in place, and the attachment list leaves it out', async () => {
  const { galleryItem, unshown } = await import('../web/src/components.tsx')
  const url = 'https://hub.test/attachments/11/report.md?ex=1&hm=2'
  const report = { id: '11', filename: 'report.md', size: 9, url, proxy_url: url }
  const photo = { id: '12', filename: 'photo.png', size: 9, url: 'https://hub.test/attachments/12/photo.png', proxy_url: 'https://hub.test/attachments/12/photo.png', content_type: 'image/png', width: 1500, height: 432 }
  const file = (u: string) => ({ type: 13, file: { url: u } })
  expect(unshown([report] as never, [file(url)])).toEqual([])
  expect(unshown([report] as never, [file('attachment://report.md'), file('https://cdn.test/attachments/1/99/other.md')])).toEqual([])
  // Inside a container too; a picture no component names stays an attachment.
  const loose = { ...photo, id: '13', filename: 'loose.png', url: 'https://hub.test/attachments/13/loose.png', proxy_url: '' }
  expect(unshown([report, photo, loose] as never, [{ type: 17, components: [{ type: 10, content: 'Notes' }, file(url), { type: 12, items: [{ media: { url: photo.url } }] }] }]).map((a) => a.id)).toEqual(['13'])
  // The gallery entry takes the attachment's size and name; alt text and spoiler stay the entry's.
  expect(galleryItem({ media: { url: 'attachment://photo.png' } }, [photo] as never)).toMatchObject({ url: photo.url, name: 'photo.png', width: 1500, height: 432, video: false, spoiler: false, missing: undefined })
  expect(galleryItem({ media: { url: photo.url }, description: 'Builds per day', spoiler: true }, [photo] as never)).toMatchObject({ name: 'Builds per day', spoiler: true })
  expect(galleryItem({ media: { url: 'https://cdn.test/other.mp4', width: 640, height: 360 } }, [photo] as never)).toMatchObject({ url: 'https://cdn.test/other.mp4', width: 640, height: 360, video: true })
})

test('a mirrored file is shown once before it is copied, once copied, and when it could not be copied', async () => {
  const { galleryItem, unshown } = await import('../web/src/components.tsx')
  const { pointAtCopies, withComponentFiles } = await import('../src/mirror-files.ts')
  const cdn = 'https://cdn.discordapp.com/attachments/21/31/notes.md?ex=1&is=2&hm=3'
  const components = () => [{ type: 17, components: [{ type: 13, file: { url: cdn, attachment_id: '31' }, name: 'notes.md', size: 9 }] }]
  const [waiting] = withComponentFiles({ components: components() })
  expect(waiting).toMatchObject({ id: '31', filename: 'notes.md' })
  expect(unshown([waiting] as never, components())).toEqual([])
  const copied = { ...waiting!, url: 'https://hub.test/attachments/31/notes.md?ex=1&hm=2', proxy_url: 'https://hub.test/attachments/31/notes.md?ex=1&hm=2' }
  expect(unshown([copied] as never, pointAtCopies(components(), [copied]))).toEqual([])
  // Gone from Discord before the copy: the component shows its note in place, never the dead link.
  const gone = { ...waiting!, url: '', proxy_url: '', missing: true }
  expect(unshown([gone] as never, pointAtCopies(components(), [gone]))).toEqual([])
  const lost = { id: '32', filename: 'a.png', size: 9, url: '', proxy_url: '', missing: true }
  expect(galleryItem({ media: { url: 'https://cdn.discordapp.com/attachments/21/32/a.png' } }, [lost] as never).missing).toBe(lost)
})

test('an attachment that a component shows is not listed again', async () => {
  const { unshown } = await import('../web/src/components.tsx')
  const at = (id: string, name: string, more = {}) => ({ id, filename: name, size: 9, url: `https://hub.test/attachments/${id}/${name}`, proxy_url: `https://hub.test/attachments/${id}/${name}`, ...more })
  const [logo, chart, secret, clip, notes] = [at('41', 'logo.png'), at('42', 'chart.png'), at('43', 'secret.png'), at('44', 'clip.mp4', { content_type: 'video/mp4' }), at('45', 'notes.md')]
  const thumbnail = { type: 9, components: [{ type: 10, content: 'Release' }], accessory: { type: 11, media: { url: logo.url } } }
  const gallery = { type: 12, items: [{ media: { url: chart.url }, description: 'Builds per day' }, { media: { url: secret.url }, spoiler: true }, { media: { url: clip.url } }] }
  const all = [logo, chart, secret, clip, notes]
  expect(unshown(all as never, [{ type: 17, components: [thumbnail, gallery] }]).map((a) => a.id)).toEqual(['45'])
  // By the attachment's id in the address too, a file that is gone included.
  const gone = { ...at('46', 'old.png'), url: '', proxy_url: '', missing: true }
  const elsewhere = [{ type: 11, media: { url: 'https://cdn.test/attachments/7/41/logo.png' } }, { type: 11, media: { url: 'https://cdn.test/attachments/7/46/old.png' } }]
  expect(unshown([logo, gone, notes] as never, elsewhere).map((a) => a.id)).toEqual(['45'])
  expect(unshown(all as never, [])).toBe(all)
})

test('a log: times faint, problems in their colour, and the words of a sentence are no level', () => {
  const out = html('log', ['2026-12-22T07:11:02.120Z hub up in 1.1 s', '[07:11:03] [warn] slow read, 412 ms', 'Dec 22 07:11:04 ERROR cannot open twin.db', 'TypeError: x is undefined', 'level=error msg="gone"', '0 errors, no error found', 'the panic is over', 'exitCode ERROR=0'].join('\n'))
  expect(out).toContain('<span class="tk-time">2026-12-22T07:11:02.120Z</span> hub up in 1.1 s\n')
  expect(out).toContain('<span class="tk-time">[07:11:03]</span><span class="tk-warn"> [warn] slow read, 412 ms</span>')
  expect(out).toContain('<span class="tk-time">Dec 22 07:11:04</span><span class="tk-bad"> ERROR cannot open twin.db</span>')
  expect(out).toContain('<span class="tk-bad">TypeError: x is undefined</span>')
  expect(out).toContain('<span class="tk-bad">level=error msg=&quot;gone&quot;</span>')
  expect(out).toContain('0 errors, no error found\nthe panic is over\nexitCode ERROR=0')
  // Every character is kept, so what he copies is the log.
  const text = 'a\n\n07:11:03 x\r\nWARN y\n'
  expect(html('log', text).replace(/<[^>]+>/g, '')).toBe(text)
  // A terminal's own colours win.
  expect(html('log', '\x1b[31mred\x1b[0m')).toContain('#dc322f')
  const long = Array.from({ length: 12_000 }, (_, i) => `line ${i} is fine and says nothing of note`).join('\n'), at = performance.now()
  expect((highlight('log', long) as unknown[]).length).toBe(1)
  expect(performance.now() - at).toBeLessThan(400)
})

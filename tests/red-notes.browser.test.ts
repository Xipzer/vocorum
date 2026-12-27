// Each red note is told as it comes up and once (web/src/red-notes.ts): the real parts that draw one, in an isolated page. What
// the recorder makes of it is in telemetry.browser.test.ts.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const origin = 'http://127.0.0.1:9881/'
let browser: Browser, script: string

beforeAll(async () => {
  if (!executablePath) return
  const more = (file: string, names: string) => ({ contents: `${fs.readFileSync(file, 'utf8')}\nexport { ${names} }`, loader: 'tsx' as const })
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', format: 'iife', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'isolated', setup(b) {
      b.onLoad({ filter: /\/Talk\.tsx$/ }, (f) => more(f.path, 'TalkEnded'))
      b.onLoad({ filter: /\/hub-away\.ts$/ }, (f) => more(f.path, 'sayAway'))
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
    } }],
    stdin: { loader: 'tsx', resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: `
      import { createRoot } from 'react-dom/client'
      import { ErrorNote } from './ErrorNote.tsx'
      import { ErrorPill, ErrorPills } from './ErrorPill.tsx'
      import { sayAway } from './hub-away.ts'
      import { onRedNote } from './red-notes.ts'
      import { store } from './store.ts'
      import { TalkEnded } from './Talk.tsx'
      import { endedTalk } from './voice.ts'
      const root = createRoot(document.getElementById('root')), told = [], retry = () => {}
      onRedNote((words) => told.push(words))
      const draw = (...parts) => root.render(<><ErrorPills /><TalkEnded />{parts}</>)
      const one = (words, busy) => <ErrorPill key="one" retry={retry} busy={busy}>{words}</ErrorPill>
      const two = <ErrorPill key="two" retry={retry}>Not renamed.</ErrorPill>
      const note = (name, style) => <div key="note" style={style}><ErrorNote>Not received by {name}.</ErrorNote></div>
      let undo
      const steps = {
        pill: () => draw(one('Not saved.')), turning: () => draw(one('Not saved.', true)), over: () => draw(one('Not saved.'), two), reworded: () => draw(one('Not saved. The file is too large.')),
        putAway: () => document.querySelector('.error-pill:not([data-gone])').click(), nothing: () => draw(),
        away: () => sayAway(true), back: () => sayAway(false),
        note: () => draw(note('Studio')), other: () => draw(note('Laptop')), hidden: () => draw(note('Tablet', { display: 'none' })),
        ended: () => endedTalk('The talk ended.'), dismissed: () => endedTalk(null),
        said: () => store.notice('Saved'), failed: () => { undo = store.fail('Not sent.', { action: { label: 'Retry', run() {} } }) }, covering: () => { undo = store.fail('Not pinned.') }, uncovered: () => undo(), calledOff: () => store.fail(''),
      }
      window.after = async (step) => {
        steps[step]()
        for (let n = 0; n < 3; n++) await new Promise((next) => requestAnimationFrame(() => setTimeout(next)))
        return [told.splice(0), document.querySelector('.error-pill:not([data-gone]) [data-words]')?.dataset.words ?? null]
      }
    ` },
  })
  script = bundle.outputFiles[0]!.text
  browser = await chromium.launch({ executablePath })
}, 60_000)
afterAll(async () => { await browser?.close() })

test.runIf(Boolean(executablePath))('each red note is told once, as it comes up', async () => {
  const p = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
  try {
    await p.route('**/*', (r) => (r.request().url() === origin ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : r.abort()))
    await p.goto(origin)
    await p.addScriptTag({ content: script })
    const after = (step: string) => p.evaluate((name) => (window as unknown as { after: (step: string) => Promise<[string[], string | null]> }).after(name), step)
    // A pill: not again as it is tried and fails while it stands, nor as a newer one over it has gone.
    expect(await after('pill')).toEqual([['Not saved.'], 'Not saved.'])
    expect(await after('turning')).toEqual([[], 'Not saved.'])
    expect(await after('pill')).toEqual([[], 'Not saved.'])
    expect(await after('over')).toEqual([['Not renamed.'], 'Not renamed.'])
    expect(await after('pill')).toEqual([[], 'Not saved.'])
    expect(await after('reworded')).toEqual([['Not saved. The file is too large.'], 'Not saved. The file is too large.'])
    // Put away, it comes up again when it has failed again.
    expect(await after('putAway')).toEqual([[], null])
    expect(await after('turning')).toEqual([[], null])
    expect(await after('pill')).toEqual([['Not saved.'], 'Not saved.'])
    // While the app says that the hub is away there is none: it comes up after that.
    await after('nothing')
    await after('away')
    expect(await after('pill')).toEqual([[], null])
    expect(await after('back')).toEqual([['Not saved.'], 'Not saved.'])
    await after('nothing')
    // In the chat: as it is drawn, not as it is drawn over, and none where only the mark stands.
    expect(await after('note')).toEqual([['Not received by Studio.'], null])
    expect(await after('note')).toEqual([[], null])
    expect(await after('other')).toEqual([['Not received by Laptop.'], null])
    await after('nothing')
    expect(await after('hidden')).toEqual([[], null])
    // A talk that ended by itself.
    expect(await after('ended')).toEqual([['The talk ended.'], null])
    expect(await after('dismissed')).toEqual([[], null])
    expect(await after('ended')).toEqual([['The talk ended.'], null])
    // What the app says for a moment: only what failed, and one it comes back to is not new.
    expect(await after('said')).toEqual([[], null])
    expect(await after('failed')).toEqual([['Not sent.'], null])
    expect(await after('covering')).toEqual([['Not pinned.'], null])
    expect(await after('uncovered')).toEqual([[], null])
    expect(await after('calledOff')).toEqual([[], null])
  } finally { await p.context().close() }
}, 60_000)

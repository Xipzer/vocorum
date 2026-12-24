// A Workspace page a test made up, as the hub hands one out: the frame's first lines, which the app writes the page's own
// words into (web/public/page-frame.js), and the words.
import fs from 'node:fs'
import path from 'node:path'
import type { Route } from 'playwright-core'

const lines = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/page-frame.js'), 'utf8')
const FRAME = `<!doctype html><meta charset="utf-8"><title></title><script>${lines}</script>`
/** Answers for the address of a page, and for that of its frame. */
export const servesPage = (html: string) => (r: Route) => r.fulfill({ contentType: 'text/html', body: new URL(r.request().url()).pathname.endsWith('/frame') ? FRAME : html })
/** Whether the app asks for a page's words. */
export const asksWords = (r: Route) => new URL(r.request().url()).searchParams.get('page') === '1'

// The eye of the width walk (widths-kit.ts), tried on a page with one fault of each kind and on the same page without:
// an eye that is shut finds nothing, and that looked like pages in which all is well.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { misfits, type Rule } from './widths-kit.ts'

const WRONG: Record<Rule, string> = {
  cut: '<div style="width:80px;overflow:hidden;white-space:nowrap">Harbour timetable for the winter</div>',
  over: '<div style="position:relative;height:30px"><span style="position:absolute;left:0;top:0">Harbour</span><b style="position:absolute;left:20px;top:2px">Timetable</b></div>',
  outside: '<button style="position:fixed;right:-30px;top:200px;width:80px;height:30px">Close</button>',
  covered: '<div style="position:relative;height:40px"><button style="width:80px;height:30px">Save</button><div style="position:absolute;inset:0;background:#333"></div></div>',
  sideways: '<div style="height:200px;overflow:auto"><div style="width:140vw;height:20px"></div></div>',
  breaks: '<button class="button" style="width:60px">Save the page</button>',
  lone: '<div style="width:90px">Out on day 4417</div>',
  room: '<div style="display:flex;width:300px;height:24px"><span style="width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Harbour timetable for the winter</span></div>',
  heads: '',
}
const RIGHT: Record<Exclude<Rule, 'heads'>, string> = {
  cut: '<div style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Harbour timetable for the winter</div>',
  over: '<div><span>Harbour</span> <b>Timetable</b></div>',
  outside: '<button style="position:fixed;right:0;top:200px;width:80px;height:30px">Close</button>',
  // The second is one and the same button, drawn twice.
  covered: '<div style="height:40px"><button style="width:80px;height:30px">Save</button></div><div style="position:relative;height:40px"><button aria-label="Again" style="position:absolute;left:0;top:0;width:80px;height:30px">Save</button><button aria-label="Again" style="position:absolute;left:0;top:0;width:80px;height:30px">Save</button></div>',
  sideways: '<div style="height:200px;overflow:auto"><div style="height:400px"></div></div>',
  breaks: '<button class="button">Save the page</button>',
  lone: '<div style="width:200px">Out on day 4417</div>',
  room: '<div style="display:flex;width:300px;height:24px"><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Harbour timetable for the winter, the summer and all that is between</span></div>',
}
const columns = (second: number) => `<div class="app" style="display:flex;height:100vh"><aside style="width:260px"><header style="height:48px">One</header></aside><section style="flex:1"><header style="height:${second}px">Two</header></section></div>`

let f: Fold, p: Page
beforeAll(async () => { if (behaviour) { f = await startFold(); p = await f.page({ width: 1000, height: 700 }) } }, 45_000)
afterAll(async () => { await f?.stop() })
const rulesOf = async (body: string) => { await p.setContent(`<!doctype html><style>*{box-sizing:border-box}body{margin:0;min-height:600px;padding:0 8px;font:14px/18px sans-serif}</style>${body}`); return [...new Set((await misfits(p)).map((x) => x.rule))] }

const feet = (high: number) => `<div class="app" style="height:100vh"><aside class="sidebar"><div class="user-panel" style="position:fixed;left:8px;bottom:8px;width:200px;height:58px">Sam</div></aside><section class="chat"><div class="footer" style="position:fixed;left:260px;right:8px;bottom:8px;height:${high}px"><p style="margin:0">Message</p></div></section></div>`

test.skipIf(!behaviour)('each kind of misfit is found where it is, and none where there is none', async () => {
  for (const [rule, html] of Object.entries(WRONG)) expect.soft(await rulesOf(rule === 'heads' ? columns(56) : html), rule).toContain(rule)
  for (const [rule, html] of Object.entries(RIGHT)) expect.soft(await rulesOf(html), `${rule}, right`).toEqual([])
  expect.soft(await rulesOf(columns(48)), 'heads, right').toEqual([])
  expect.soft(await rulesOf(feet(48)), 'feet').toEqual(['heads'])
  expect.soft(await rulesOf(feet(58)), 'feet, right').toEqual([])
}, 60_000)

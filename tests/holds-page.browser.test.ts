// What he sees in a list stays where it is also as the page around it changes: it is turned, drawn smaller or another way for another
// width, it gets taller as the keyboard goes, something over the list moves it, and the cards in it fold and grow (scroll-anchor.ts,
// rows-glide.ts, card-grows.ts). And what he has pressed stays under his pointer. What changes in the list itself is in holds-place.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { bare, does, errors, presses, rowsOf, startBare, type Bare } from './bare-kit.ts'
import { ready, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { held, scrollList, watchHeld } from './holds-kit.ts'

const check = test.skipIf(!ready)
let f: Fold | undefined
beforeAll(async () => { if (ready) f = await startBare() }, 120_000)
afterAll(async () => { await f?.stop() })
afterEach(() => { expect(errors.splice(0)).toEqual([]) })

/** A list whose rows wrap, which can be turned, and what he sees of it: the rows that are whole, and where the first of them stands. */
const wraps = async () => {
  const words = (n: number) => 'and a few words more '.repeat(n % 4 * 3)
  const p = await bare('.row { height: auto; padding: 10px } body { width: 300px }', Array.from({ length: 40 }, (_, i) => `<div class="row" id="r${i}">Row ${i} ${words(i)}</div>`).join(''))
  const turn = (wide: number) => p.evaluate(async (wide) => { document.body.style.width = `${wide}px`; await new Promise((done) => setTimeout(done, 400)) }, wide)
  const sees = () => p.evaluate(() => {
    const list = document.getElementById('list')!, view = list.getBoundingClientRect(), rows = [...list.children].filter((row) => { const r = row.getBoundingClientRect(); return r.top >= view.top && r.bottom <= view.bottom })
    return { rows: rows.map((row) => row.id), at: Math.round(rows[0]!.getBoundingClientRect().top - view.top), top: list.scrollTop }
  })
  return { p, turn, sees }
}
check('he goes on from where he was for a moment, and turns the phone before the list has come to rest: it shows where he went', async () => {
  const { p, turn, sees } = await wraps()
  try {
    await p.evaluate(async () => {
      const list = document.getElementById('list')!, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      list.scrollTop = 200
      await wait(40)
      list.scrollTop = 900
      await wait(130)
    })
    const first = await sees()
    await turn(700)
    expect((await sees()).rows).toEqual(expect.arrayContaining(first.rows.slice(0, 3)))
    await turn(300)
    expect(await sees()).toEqual(first)
  } finally { await p.context().close() }
}, 60_000)

check('at another width what he went to stays, and turned back the list shows just what it showed, also with a row that has risen since', async () => {
  const { p, turn, sees } = await wraps()
  try {
    await p.evaluate(() => { document.getElementById('list')!.scrollTop = 900 })
    // Turned at once, before it is known to stand.
    await p.waitForTimeout(60)
    const first = await sees()
    await turn(700)
    const wide = await sees()
    expect(wide.rows).toEqual(expect.arrayContaining(first.rows.slice(0, 3)))
    expect(wide.top).toBeLessThan(first.top - 50)
    await turn(300)
    expect(await sees()).toEqual(first)
    // The first of them goes to the top of the list by itself.
    await p.evaluate((id) => { const row = document.getElementById(id)!; row.parentElement!.prepend(row) }, first.rows[0]!)
    await p.waitForTimeout(400)
    const risen = await sees()
    expect(risen.rows).toEqual(expect.arrayContaining(first.rows.slice(1, 4)))
    await turn(700)
    expect((await sees()).rows).toEqual(expect.arrayContaining(first.rows.slice(1, 3)))
    await turn(300)
    expect(await sees()).toEqual(risen)
  } finally { await p.context().close() }
}, 60_000)

check('gone away and back to just where the list had been put is his own way too: turned and turned back it shows what he saw there', async () => {
  const { p, turn, sees } = await wraps()
  const goes = async (top: number) => { await p.evaluate((top) => { document.getElementById('list')!.scrollTop = top }, top); await p.waitForTimeout(500) }
  try {
    await goes(900)
    const first = await sees()
    for (const away of [false, true]) {
      if (away) { await goes(200); await goes(900) }
      await turn(700)
      await turn(300)
      expect(await sees(), away ? 'gone away and back' : 'at first').toEqual(first)
    }
  } finally { await p.context().close() }
}, 60_000)

// Settings, Devices: on a phone on its side its parts are others, and one of them unfolds there. That begins once the list has been put
// right, and makes it shorter than it takes for that: its browser fits it to that end, which is no way of his.
for (const [how, after] of [['', 8], [', also where it is all in view for a moment', 2]] as const) check(`a page drawn another way for another width, in which a part unfolds then, shows what he saw, and turned back just what it showed${how}`, async () => {
  const p = await bare('.part { display: flow-root; overflow: clip }', '')
  try {
    expect(await p.evaluate(async (after) => {
      const list = document.getElementById('list')!, said: string[] = [], frame = () => new Promise(requestAnimationFrame), rows = (from: number, n: number, as: string) => Array.from({ length: n }, (_, i) => `<${as} class="row">Row ${from + i}</${as}>`).join('')
      let wide = 0
      const draw = () => { const as = wide > 300 ? 'div' : 'section'; list.innerHTML = `<${as} class="part">${rows(0, 20, as)}</${as}>${rows(20, after, as)}` }
      new ResizeObserver(() => { if (wide !== list.clientWidth) { wide = list.clientWidth; setTimeout(draw, 30) } }).observe(list)
      new MutationObserver(async () => {
        const part = list.querySelector<HTMLElement>('.part')!, whole = part.offsetHeight
        for (let high = 100; high < whole; high += 90) { part.style.height = `${high}px`; await frame() }
        part.style.height = ''
      }).observe(list, { childList: true })
      const says = async () => {
        await new Promise((done) => setTimeout(done, 900))
        const view = list.getBoundingClientRect().top, first = [...list.querySelectorAll('.row')].find((one) => one.getBoundingClientRect().top >= view)!
        said.push(`${first.textContent} at ${Math.round(first.getBoundingClientRect().top - view)}`)
      }
      await says()
      list.scrollTop = 800
      await says()
      for (const width of ['250px', '', '250px', '']) { list.style.width = width; await says() }
      return said
    }, after)).toEqual(['Row 0 at 18', ...Array(5).fill('Row 12 at 34')])
  } finally { await p.context().close() }
}, 60_000)

// Settings on a phone: on its side there is room for all of a row, and once the page knows, each of them is another box of another height,
// and there can be more under them, or over them. What he read is known by its words; where all say the same he stays as far down.
for (const [how, name, more, seen, line] of [
  ['', 'Row', [0, 0], ['Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42'], false],
  [', also with more under them and over them there', 'Row', [260, 1900], ['Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42', 'Row 18 at 12', 'Row 18 at 42'], false],
  [', also where each is one line there, and boxes in boxes here', 'Row', [0, 0], Array(5).fill('Row 18 at 42'), true],
  [', also where all of them say the same', '', [0, 0], ['18 at 42', '18 at 58', '18 at 42', '18 at 58', '18 at 42'], false],
] as const) check(`a page that draws its rows another way for another width shows the same ones, and turned back just what it showed${how}`, async () => {
  const p = await bare('', '')
  try {
    expect(await p.evaluate(async ([name, [over, under], line]) => {
      const list = document.getElementById('list')!, said: string[] = [], box = (high: number, inside: string) => `<div style="height: ${high}px">${inside}</div>`
      let wide = 0
      const row = (_: unknown, i: number) => (line ? (wide > 300 ? `<div class="row" style="padding-top: 20px" data-n="${i}"><p><b>${name} ${i}</b></p></div>` : `<section class="row" data-n="${i}">${name} ${i}</section>`) : wide > 300 ? `<div class="row" data-n="${i}"><b>${name ? `${name} ${i}` : 'A row'}</b><i>more</i></div>` : `<section class="row" style="height: 90px" data-n="${i}"><p><b>${name ? `${name} ${i}` : 'A row'}</b></p><i>more</i></section>`)
      const draw = () => { list.innerHTML = `${wide > 300 ? '' : box(over, 'Over them')}${Array.from({ length: 40 }, row).join('')}${wide > 300 ? '' : box(under, 'Under them')}` }
      new ResizeObserver(() => { if (wide !== list.clientWidth) { wide = list.clientWidth; setTimeout(draw, 30) } }).observe(list)
      const rests = () => new Promise((done) => setTimeout(done, 400))
      const says = async () => {
        await rests()
        const view = list.getBoundingClientRect().top, first = [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.getBoundingClientRect().top >= view)!
        said.push(`${name ? `${name} ` : ''}${first.dataset['n']} at ${Math.round(first.getBoundingClientRect().top - view)}`)
      }
      await rests()
      list.scrollTop = 1200
      await says()
      for (const width of ['250px', '', '250px', '']) { list.style.width = width; await says() }
      return said
    }, [name, more, line] as const)).toEqual(seen)
  } finally { await p.context().close() }
}, 60_000)

check('a list that something over it moves whole has gone nowhere itself: at its next word none of its rows comes back from where it was', async () => {
  for (const at of [0, 300]) {
    const p = await bare('', `<div id="over" class="row"></div><div id="rows">${rowsOf(30)}</div>`, 'rows')
    const is = { went: [0], glides: 0 }
    try {
      await does(p, '', at ? { list: at } : {}, [])
      // At once and without a word, as a part over it opens or a picture gives way. Then the list changes, then both do in one step.
      expect(await does(p, 'by("over").style.height = "200px"', {}, ['r5']), `${at}`).toMatchObject(at ? is : { went: [140], glides: 0 })
      expect(await does(p, 'by("r5").textContent = "Another word"', {}, ['r5']), `${at}`).toMatchObject(is)
      expect(await does(p, 'by("over").style.height = "100px"; by("r5").textContent = "And one more"', {}, ['r5']), `${at}`).toMatchObject(at ? is : { went: [-100], glides: 0 })
      expect(await does(p, 'by("over").remove(); by("r5").textContent = "The last"', {}, ['r5']), `${at}`).toMatchObject(at ? is : { went: [-108], glides: 0 })
      // What its own rows do is seen as ever.
      expect((await does(p, 'by("r5").remove()', {}, [])).glides, `${at}`).toBeGreaterThan(0)
      // Drawn off its place whole, as the side of a first screen under its picture: no row of it goes for that.
      expect(await does(p, 'by("rows").animate([{ transform: "translateY(80px)" }, {}], 200); by("r4").textContent = "On its way"', {}, ['r4']), `${at}`).toMatchObject({ went: [0], glides: 1 })
    } finally { await p.context().close() }
  }
}, 60_000)

check('a list he has gone past draws none of its rows into his view as one of them goes', async () => {
  const p = await bare('', `<div id="rows">${rowsOf(12)}</div>${rowsOf(30, 'z')}`, 'rows')
  try {
    expect(await does(p, 'by("r3").remove()', { list: 12 * 68 + 12 }, ['z0', 'z4'])).toEqual({ went: [0, 0], scrolled: [-68], glides: 0 })
    expect(await does(p, 'by("r2").before(row())', { list: 11 * 68 + 12 }, ['z0', 'z4'])).toEqual({ went: [0, 0], scrolled: [68], glides: 0 })
  } finally { await p.context().close() }
}, 60_000)

check('a row he saw cut by the edge goes in one move, also as something over its list grows in the same step', async () => {
  const p = await bare('', `<div id="over" class="row"></div><div id="rows">${rowsOf(30)}</div>`, 'rows')
  try {
    const way = await p.evaluate(async () => {
      const by = (id: string) => document.getElementById(id)!, foot = by('list').getBoundingClientRect().bottom, cut = [...by('rows').children].find((row) => row.getBoundingClientRect().bottom > foot)!
      const seen = foot - cut.getBoundingClientRect().top
      by('over').style.height = '90px'
      by('rows').prepend(cut)
      await new Promise((done) => setTimeout(done, 0))
      return { seen, ways: cut.getAnimations().map((a) => Object.keys((a.effect as KeyframeEffect).getKeyframes()[0]!).filter((key) => /opacity|transform/.test(key))) }
    })
    expect(way.seen).toBeGreaterThan(0)
    expect(way.seen, 'less than what grows over it').toBeLessThan(30)
    expect(way.ways).toEqual([['transform']])
  } finally { await p.context().close() }
}, 60_000)

check('a list first read as its dialog came in smaller has none of its rows set off as one comes above what he sees', async () => {
  const p = await bare('', `<div style="height: 300px">Over it</div><div id="rows">${rowsOf(30)}</div><div id="other"></div>`, 'other')
  try {
    expect(await p.evaluate(async () => {
      const by = (id: string) => document.getElementById(id)!, list = by('list'), rows = by('rows'), frame = () => new Promise(requestAnimationFrame)
      const comes = list.animate([{ transform: 'scale(0.9)' }, { transform: 'none' }], 200)
      comes.pause()
      ;(window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide(rows)
      await frame(); await frame()
      comes.finish()
      await frame()
      list.scrollTop = 900; await frame(); await frame()
      const row = by('r12'), was = row.getBoundingClientRect().top, off = new Set<number>()
      rows.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
      for (let i = 0; i < 4; i++) { await frame(); off.add(Math.round(row.getBoundingClientRect().top - was)) }
      return { off: [...off], sets: [...rows.children].filter((el) => el.getAnimations().length).length, top: list.scrollTop }
    })).toEqual({ off: [0], sets: 0, top: 968 })
  } finally { await p.context().close() }
}, 60_000)

check('a list drawn smaller, under another card or as its dialog comes in, holds what he looks at by where it stands', async () => {
  const p = await bare('body { transform-origin: 50% 0 }', rowsOf(60))
  const drawn = (scale: string) => p.evaluate((scale) => { document.body.style.scale = scale }, scale)
  try {
    // Another card came over it as he stood there, a row came in above, and the card went.
    await does(p, '', { list: 900 }, [])
    await drawn('0.94')
    await does(p, 'by("list").prepend(row())', {}, [])
    await drawn('')
    expect(await p.locator('#list').evaluate((el) => Math.round(el.scrollTop))).toBe(968)
    // It was put there as it still came in.
    await drawn('0.9')
    await does(p, '', { list: 1400 }, [])
    await drawn('')
    expect(await does(p, 'by("list").prepend(row("next"))', {}, ['r24'])).toMatchObject({ went: [0] })
    expect(await p.locator('#list').evaluate((el) => Math.round(el.scrollTop))).toBe(1468)
  } finally { await p.context().close() }
}, 60_000)

// WebKit goes on with the glide of a sheet (one rides up with the keyboard) while it is asked where its things stand, by a step each ms: what came
// above him meanwhile had his list up to 14 px off. Here every fifth question finds it 3 px further.
check('in a sheet that is on its way itself what he sees stays where it is in its list', async () => {
  const p = await bare('', rowsOf(60))
  try {
    await does(p, '', { list: 900 }, [])
    expect(await p.evaluate(async () => {
      const list = document.getElementById('list')!, ask = Element.prototype.getBoundingClientRect, frame = () => new Promise(requestAnimationFrame), at: number[] = []
      let asked = 0
      Element.prototype.getBoundingClientRect = function () { const { x, y, width, height } = ask.call(this); return new DOMRect(x, y - 3 * Math.floor(++asked / 5), width, height) }
      for (let i = 0; i < 6; i++) {
        list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' }))
        await frame(); await frame()
        at.push(list.scrollTop)
      }
      return at
    })).toEqual([968, 1036, 1104, 1172, 1240, 1308])
  } finally { await p.context().close() }
}, 60_000)

check('a view that gets taller, as the keyboard goes, shows the end of the list at its foot, and leaves the rest where it is', async () => {
  const p = await bare('', rowsOf(30))
  const tall = (px: number) => p.evaluate(async (px) => { document.getElementById('list')!.style.height = `${px}px`; await new Promise((done) => setTimeout(done, 300)) }, px)
  const stands = () => p.locator('#list').evaluate((el) => ({ room: (window as unknown as Bare).room(el), top: el.scrollTop, gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) }))
  try {
    await does(p, '', { list: 9999 }, [])
    await tall(300)
    await does(p, '', { list: 9999 }, [])
    await tall(500)
    expect(await stands()).toMatchObject({ room: 0, gap: 0 })
    await does(p, '', { list: 700 }, [])
    await tall(300)
    await tall(500)
    expect(await stands()).toMatchObject({ room: 0, top: 700 })
  } finally { await p.context().close() }
}, 60_000)

// A page of Settings with a code that runs out: the clock's word changes as its card is on its way to a lower height. The card is measured
// anew then, and is as low as it will be for as long as that takes: the browser fitted the list to that end, 67 px up.
check('a card folds at the end of a list, and a clock in it goes on meanwhile: what he sees stays by the pixel, and so it does above him', async () => {
  const p = await bare('.card { background: #ddd } .card .row:first-child { margin-top: 0 }', `<div class="card" id="over">${rowsOf(8, 'o')}</div>${rowsOf(20)}<div class="card" id="card">${rowsOf(12, 'c')}</div>`)
  try {
    await p.evaluate(() => { for (const id of ['over', 'card']) (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById(id)!) })
    for (const [id, last, where] of [['card', 'c', 'end'], ['over', 'o', 'end'], ['over', 'o', 'middle']] as const) {
      await scrollList(p, '#list', where)
      await p.waitForTimeout(400)
      await watchHeld(p, '#list')
      const low = await p.evaluate(async ([id, last, where]) => {
        const card = document.getElementById(id!)!, frame = () => new Promise(requestAnimationFrame), was = card.offsetHeight
        // The rows that go stand below what he sees, or above it.
        for (let n = where === 'end' && id === 'card' ? 9 : 5; n < 20; n++) document.getElementById(`${last}${n}`)?.remove()
        // Slowly, so that a busy computer draws it half-way too.
        for (const run of card.getAnimations()) run.playbackRate = 0.25
        const heights = new Set<number>()
        for (let i = 0; i < 12; i++) {
          await frame()
          heights.add(card.offsetHeight)
          if (i % 4 === 3) document.getElementById(`${last}0`)!.textContent = `${i} left`
        }
        return { was, heights: heights.size }
      }, [id, last, where] as const)
      if (id === 'card') expect(low.heights, 'it folds meanwhile').toBeGreaterThan(3)
      expect((await held(p)).moved, `${id}, ${where}`).toEqual([])
    }
  } finally { await p.context().close() }
}, 60_000)

// The channel list's foot goes down with an iPhone's keyboard, and the emoji's stays until their sheet has come: written in the same place,
// what holds him came by and by with that and was read before it was there. An empty strip as tall as the list was left under its last row.
check('a foot its page eases takes nothing from the room that holds him, nor that from the foot: each counts at once and by itself', async () => {
  const eased = (ms: string) => `#list { padding-bottom: var(--own, 20px); transition: padding-bottom ${ms} linear } #list.at-once { transition: none }`
  for (const ms of ['300ms', '0s 300ms']) {
    const p = await bare(eased(ms), rowsOf(30))
    try {
      expect(await p.evaluate(async () => {
        const { room, rests } = window as unknown as Bare, list = document.getElementById('list')!, by = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame)
        const own = async (px: number, atOnce: boolean) => { list.classList.toggle('at-once', atOnce); await frame(); list.style.setProperty('--own', `${px}px`); await frame() }
        const top = (id: string) => by(id).getBoundingClientRect().top, under = () => Math.round(list.getBoundingClientRect().bottom - list.lastElementChild!.getBoundingClientRect().bottom), is: Record<string, unknown> = {}
        list.scrollTop = 9999; await rests(300)
        by('r28').textContent = 'Another word'; await rests(700)
        is['at its end'] = `room ${room(list)}, its last row ${under()} above its foot`
        const was = top('r24'), off = new Set<number>()
        by('r29').remove(); by('r28').remove()
        for (let i = 0; i < 20; i++) { await frame(); off.add(Math.round(top('r24') - was)) }
        await rests(700)
        is['two go from it'] = `went ${[...off].join(' and ')}, room ${room(list)}`
        // The keyboard comes: there is room for it besides, and the last row goes clear of it.
        await own(320, true); list.scrollTop = 9999; await frame()
        is['the keyboard comes'] = `its last row ${under()} above its foot`
        await rests(300); list.scrollTop -= 300; await rests(300); list.scrollTop = 9999; await rests(300)
        const less = under()
        // It goes, he stands at the end, and rows above him change meanwhile: all goes down with the foot. One comes as a picture is
        // made, one between two, one only gets longer.
        const at = new Set<number>(), { port1, port2 } = new MessageChannel(), comes = () => { list.prepend(Object.assign(document.createElement('div'), { className: 'row', textContent: 'New' })) }
        port1.onmessage = comes
        await own(20, false)
        for (let i = 0; i < 60; i++) {
          if (i === 2) comes()
          if (i === 5) port2.postMessage(0)
          if (i === 8) by('r3').style.height = '99px'
          await frame()
          if (i !== 8) at.add(Math.round(list.scrollHeight - list.scrollTop - list.clientHeight))
        }
        await rests(500)
        is['it goes'] = `from ${less}, off its end by ${[...at].join(' and ')}, its last row ${under()} above its foot`
        // Told by nothing else: he stood that far from its end already.
        await own(320, true); list.scrollTop = 9999; await rests(300)
        list.scrollTop -= 300; await rests(300); await own(20, false); await rests(700)
        const before = top('r24')
        by('r27').remove(); await rests(300)
        is['one goes after that'] = `went ${Math.round(top('r24') - before)}`
        return is
      }), ms).toEqual({
        'at its end': 'room 0, its last row 20 above its foot', 'two go from it': 'went 0, room 136', 'the keyboard comes': 'its last row 456 above its foot',
        'it goes': 'from 320, off its end by 0, its last row 20 above its foot', 'one goes after that': 'went 0' })
    } finally { await p.context().close() }
  }
}, 90_000)

check('of tall rows in a low view the one he sees the end of holds it once the only other one goes', async () => {
  const p = await bare('#list { height: 200px } .row { height: 150px }')
  try {
    // At its end: the end of the last but one, and the last one whole.
    expect(await does(p, 'by("r29").remove()', { list: 9999 }, ['r28'])).toMatchObject({ went: [0] })
    // In the middle what is below it comes up, and it stays as ever.
    expect(await does(p, 'by("r12").remove()', { list: 1772 }, ['r11'])).toMatchObject({ went: [0], scrolled: [0] })
  } finally { await p.context().close() }
}, 60_000)

// The channel list went up by itself: "Invite People" stands on a row only while the pointer is there.
for (const signs of [1, 4]) check(`a row cut by the edge that shows ${signs === 1 ? 'a sign' : 'its buttons'} only while his pointer is on it holds the list as well once that has gone`, async () => {
  const p = await bare('body { padding-top: 90px } .row { position: relative } .signs { display: none; position: absolute; inset: 30px 0 auto auto } .on > .signs { display: flex }',
    Array.from({ length: 30 }, (_, i) => `<div class="row" id="r${i}">Row ${i}<span class="signs">${'<svg width="16" height="16"><path d="M0 0h16v16z"/></svg>'.repeat(signs)}</span></div>`).join(''))
  try {
    // Its words are out of sight, its signs are not.
    const top = await p.evaluate(() => { const row = document.getElementById('r5')!; row.classList.add('on'); return Math.round(row.getBoundingClientRect().top - document.getElementById('list')!.getBoundingClientRect().top) + 26 })
    expect(await does(p, 'by("r5").classList.remove("on"); by("r2").remove()', { list: top }, ['r5', 'r7'])).toMatchObject({ went: [0, 0], scrolled: [-68] })
  } finally { await p.context().close() }
}, 60_000)

check('a box that shows another page from now on holds nothing of the one before', async () => {
  const p = await bare('', rowsOf(60))
  try {
    // As long as where he stands and a little more, and much shorter than that.
    for (const rows of [40, 12]) {
      await does(p, `by("list").innerHTML = '${rowsOf(rows, 'other')}'`, { list: 2600 }, ['list'])
      expect(await p.locator('#list').evaluate((el) => ({ room: (window as unknown as Bare).room(el), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) }))).toEqual({ room: 0, gap: 0 })
      await p.evaluate((rows) => { document.getElementById('list')!.innerHTML = rows }, rowsOf(60))
    }
  } finally { await p.context().close() }
}, 60_000)

check('what comes in twice above him on his way, and is taller than what is above him, is not drawn over what he sees', async () => {
  const p = await bare('', rowsOf(60))
  try {
    const said = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      const view = list.getBoundingClientRect(), box = (row: Element) => row.getBoundingClientRect()
      const older = () => list.prepend(...Array.from({ length: 12 }, () => Object.assign(document.createElement('div'), { className: 'row', textContent: 'Older' })))
      const rows = [...list.children], off: number[] = []
      let over = 0
      // Two of those in view where one belongs.
      const look = () => { const seen = [...list.children].map(box).filter((r) => r.bottom > view.top && r.top < view.bottom).sort((a, b) => a.top - b.top); over += seen.filter((r, i) => i && r.top < seen[i - 1]!.bottom - 1).length }
      list.scrollTop = 900
      await wait(500)
      for (let i = 0; i < 20; i++) {
        const row = rows.find((row) => box(row).top > view.top + 60)!, was = box(row).top
        list.scrollTop -= 20
        await frame()
        if (i === 4 || i === 10) older()
        await frame()
        look()
        off.push(Math.round(box(row).top - was - 20))
      }
      const row = rows.find((row) => box(row).top > view.top + 60)!, was = box(row).top
      for (let i = 0; i < 20; i++) { await wait(30); look(); off.push(Math.round(box(row).top - was)) }
      return { off: off.filter(Boolean), over, margins: [...list.children].filter((row) => getComputedStyle(row).marginTop !== '8px').length }
    })
    expect(said).toEqual({ off: [], over: 0, margins: 0 })
  } finally { await p.context().close() }
}, 60_000)

check('of a long list only the rows about what he sees are read as he scrolls', async () => {
  const p = await bare('', rowsOf(3000))
  try {
    const reads = await p.evaluate(async () => {
      const list = document.getElementById('list')!, frame = () => new Promise(requestAnimationFrame), { getBoundingClientRect } = Element.prototype
      const rests = () => new Promise((done) => setTimeout(done, 600))
      list.scrollTop = 150_000
      await rests()
      let reads = 0
      const began = performance.now()
      Element.prototype.getBoundingClientRect = function () { reads++; return getBoundingClientRect.call(this) }
      for (let i = 0; i < 60; i++) { list.scrollTop += 300; await frame() }
      await rests()
      Element.prototype.getBoundingClientRect = getBoundingClientRect
      // Ten looks a second, however slow the pictures come.
      return { all: reads, each: reads / ((performance.now() - began) / 100) }
    })
    expect(reads.all).toBeGreaterThan(0)
    expect(reads.each, 'a look').toBeLessThan(40)
    expect(await does(p, 'by("list").prepend(row())', { list: 170_000 }, ['r2502'])).toMatchObject({ went: [0], scrolled: [68] })
  } finally { await p.context().close() }
}, 60_000)

check('a card takes at once what comes in it out of his sight, above or below, and grows for what he sees come', async () => {
  const p = await bare('.card { padding: 8px 0; margin-top: 8px; background: #ddd }', `<section class="card" id="card">${rowsOf(12)}</section><section class="card">${rowsOf(20, 'z')}</section>`)
  try {
    await p.evaluate(() => { (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById('card')!) })
    expect(await does(p, 'by("r0").before(row())', { list: 500 }, ['r8', 'r11', 'z0'])).toEqual({ went: [0, 0, 0], scrolled: [68], glides: 0 })
    // Gone again, and with the list at its end, which the browser fits by itself.
    expect(await does(p, 'by("new").remove()', { list: 568 }, ['r8', 'r11', 'z0'])).toEqual({ went: [0, 0, 0], scrolled: [-68], glides: 0 })
    await p.evaluate(() => { for (let i = 5; i < 20; i++) document.getElementById(`z${i}`)!.remove() })
    expect(await does(p, 'by("r0").before(row())', { list: 9999 }, ['r11', 'z0', 'z4'])).toEqual({ went: [0, 0, 0], scrolled: [68], glides: 0 })
    expect(await does(p, 'by("new").remove()', { list: 9999 }, ['r11', 'z0', 'z4'])).toEqual({ went: [0, 0, 0], scrolled: [-68], glides: 0 })
    const seen = await does(p, 'by("r9").before(row("in"))', { list: 500 }, ['r8', 'z0'])
    expect(seen).toMatchObject({ went: [0, 68], scrolled: [0] })
    expect(seen.glides).toBeGreaterThan(0)
    // Nor does it go there with its foot out of sight under what he sees.
    expect(await does(p, 'by("in").remove()', { list: 100 }, ['r2', 'r5'])).toEqual({ went: [0, 0], scrolled: [0], glides: 0 })
    expect(await does(p, 'by("r11").after(row("under"))', { list: 100 }, ['r2', 'r5'])).toEqual({ went: [0, 0], scrolled: [0], glides: 0 })
    // Nor where what comes in it is no whole pixels high, and what he sees already stands a part of one off.
    expect(await p.evaluate(async () => {
      const list = document.getElementById('list')!, card = document.getElementById('card')!, tall = document.getElementById('r1')!, frame = () => new Promise(requestAnimationFrame), { rests } = window as unknown as Bare
      let glides = 0
      for (const [part, high] of [[0.9, 52.45], [0.8, 47.4], [-0.9, 52.55], [-0.7, 60.6]] as const) {
        tall.style.height = ''
        list.scrollTop = list.scrollTop === 500 ? 520 : 500
        await rests(300)
        tall.style.height = `${tall.offsetHeight + part}px`
        await frame(); await frame()
        const came = Object.assign(document.createElement('div'), { className: 'row', style: `height: ${high}px` })
        document.getElementById('r0')!.before(came)
        for (let i = 0; i < 3; i++) { await frame(); glides += card.getAnimations().length }
        await rests(300)
        came.remove()
        await rests(300)
      }
      return glides
    })).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// A page of Settings on an iPad: what came first in a card had the first line's margin of -12 px count no more, so all in the card went 12 px
// further than the card grew. By the sum alone the card was taken for one in his sight, and all under it leapt up by 90 px and came back.
check('cards take at once what changes above him also where more than that changes in the same step, and glide only what he sees come', async () => {
  // Its cards are no rows that glide: that would draw those under it back to where they stood.
  const p = await bare('.card { margin-top: 24px; background: #ddd } .card > :first-child { margin-top: -12px } .card > .row.new:first-child { margin-top: 0 }',
    `<section class="card" id="a">${rowsOf(6, 'a')}</section><section class="card" id="b">${rowsOf(8, 'b')}</section><section class="card" id="c">${rowsOf(20, 'c')}</section>`, 'c')
  try {
    await p.evaluate(() => { for (const id of ['a', 'b']) (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById(id)!) })
    /** In each picture: how far what he sees above what comes in his sight went, and what is under that; and all of it at the end. */
    const goes = (act: string, stays: string[], under: string) => p.evaluate(async ({ act, stays, under }) => {
      const by = (id: string) => document.getElementById(id)!, frame = () => new Promise(requestAnimationFrame), list = by('list'), row = (id = 'new') => Object.assign(document.createElement('div'), { className: 'row new', id, textContent: 'New' })
      await (window as unknown as Bare).rests(400)
      const top = (id: string) => Math.round(by(id).getBoundingClientRect().top), stood = stays.map(top), was = top(under), at = list.scrollTop, off = new Set<number>(), way: number[] = []
      ;(new Function('by', 'row', act) as (...a: unknown[]) => void)(by, row)
      const until = performance.now() + 700
      do {
        await frame()
        stays.forEach((id, i) => off.add(top(id) - stood[i]!))
        way.push(top(under) - was)
      } while (performance.now() < until || list.getAnimations({ subtree: true }).some((run) => run.playState === 'running'))
      return { stays: [...off], under: { least: Math.min(...way), most: Math.max(...way), end: way.at(-1), onItsWay: way.some((px) => Math.abs(px) > 2 && Math.abs(px - way.at(-1)!) > 2) }, scrolled: list.scrollTop - at }
    }, { act, stays, under })
    const still = { least: 0, most: 0, end: 0, onItsWay: false }
    // b2 is the first row in view, with b7 and the card under it.
    await p.evaluate(() => { document.getElementById('list')!.scrollTop = 560 })
    const cut = await p.evaluate(() => { const list = document.getElementById('list')!.getBoundingClientRect(), b = document.getElementById('b')!.getBoundingClientRect(); return b.top < list.top && b.bottom < list.bottom })
    expect(cut, 'the second card begins above what he sees and ends in it').toBe(true)
    expect(await goes('by("b0").before(row())', ['b3', 'b7', 'c0'], 'c1'), 'before the first line: the card is 68 px longer, and 12 lower').toEqual({ stays: [0], under: still, scrolled: 80 })
    expect(await goes('by("new").remove()', ['b3', 'b7', 'c0'], 'c1'), 'and gone again').toEqual({ stays: [0], under: still, scrolled: -80 })
    expect(await goes('by("a1").after(row("one")); by("b0").after(row("two"), row("three"))', ['b3', 'b7', 'c0'], 'c1'), 'in two cards').toEqual({ stays: [0], under: still, scrolled: 204 })
    expect(await goes('by("one").remove(); by("two").remove()', ['b3', 'b7', 'c0'], 'c1'), 'gone from two').toEqual({ stays: [0], under: still, scrolled: -136 })
    // Above him and in his sight in one card: that above is there at once, and only the other comes.
    const both = await goes('by("three").remove(); by("b5").after(row("in"), row("more"))', ['b3', 'b5'], 'c0')
    expect(both, 'above and in view').toMatchObject({ stays: [0], under: { end: 136, onItsWay: true }, scrolled: -68 })
    expect(both.under.least, 'never the other way').toBeGreaterThanOrEqual(0)
    expect(both.under.most, 'nor past it').toBeLessThanOrEqual(136)
    // Above him in one card, in his sight in another.
    const apart = await goes('by("a2").remove(); by("in").remove()', ['b3', 'b5'], 'c0')
    expect(apart, 'above, and in view in the next one').toMatchObject({ stays: [0], under: { end: -68, onItsWay: true }, scrolled: -68 })
    expect(apart.under.most).toBeLessThanOrEqual(0)
    expect(apart.under.least).toBeGreaterThanOrEqual(-68)
    // What he has his finger on stays, also in a card that begins in his sight: what comes over it there goes up.
    await p.evaluate(async () => { document.getElementById('list')!.scrollTop = 12; await (window as unknown as Bare).rests(400) })
    const at = (await p.locator('#a3').boundingBox())!
    await p.mouse.move(at.x + 20, at.y + 20)
    await p.mouse.down()
    expect(await goes('by("a0").after(row("over"))', ['a3', 'a5'], 'b0'), 'over what he presses').toEqual({ stays: [0], under: still, scrolled: 68 })
    await p.mouse.up()
  } finally { await p.context().close() }
}, 60_000)

// In the list at the side of Settings the parts of the open page fold as he picks another one below them: that went up from under his
// pointer by as much, and the next press hit something else.
check('what he has just pressed stays under his pointer as something above it goes; what comes above it, and one that goes itself, take their place as ever', async () => {
  const fold = '<div class="fold" id="fold"><div>' + rowsOf(3, 'f') + '</div></div>', rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `<div class="row" id="r${from + i}"><button id="b${from + i}"><svg id="s${from + i}" viewBox="0 0 9 9" width="16" height="16"><path d="M0 0h9v9H0z"/></svg><i id="i${from + i}">Row ${from + i}</i></button></div>`).join('')
  const css = '.fold { display: grid; grid-template-rows: 1fr; transition: grid-template-rows 200ms } .fold.shut { grid-template-rows: 0fr } .fold > div { overflow: hidden; min-height: 0 } button { height: 40px } #card { background: #ddd } svg { transition: rotate 200ms } .turned { rotate: 90deg }'
  // With rows that glide to their places, and with none.
  for (const glides of inTurn(['list', 'r0'], 1)) {
    const p = await bare(css, `<section id="card">${rows(0, 6)}</section>` + rows(6, 9) + fold + rows(9, 30), glides)
    try {
      await p.evaluate(() => { (window as unknown as { cardGrows: (el: HTMLElement) => () => void }).cardGrows(document.getElementById('card')!) })
      const stays = { off: [], room: 0 }
      // Something above it goes, at once or by and by, and what stands over that comes down to it.
      expect(await presses(p, 'b13', 'by("r12").remove()', ['r11', 'r14']), 'a row above it goes').toMatchObject({ ...stays, went: [0, 68, 0], scrolled: -68 })
      expect(await presses(p, 'b13', 'by("r11").replaceWith(row("r12"))', ['r10', 'r14']), 'one for another').toMatchObject({ ...stays, went: [0, 0, 0], scrolled: 0 })
      expect(await presses(p, 'b13', 'by("fold").classList.add("shut")', ['r8', 'r9', 'r14'], { how: 'finger' }), 'a part above it folds').toMatchObject({ ...stays, went: [0, 204, 0, 0], scrolled: -204 })
      // What comes above it is what he pressed it for.
      expect(await presses(p, 'b13', 'by("fold").classList.remove("shut")', ['r8', 'r9'], { how: 'finger' }), 'it unfolds').toMatchObject({ went: [204, 0, 204], scrolled: 0, room: 0 })
      expect(await presses(p, 'b13', 'by("r10").after(row("r11"))', ['r10', 'r14']), 'a row comes above it').toMatchObject({ went: [68, 0, 68], scrolled: 0, room: 0 })
      // The arrow he hits turns as something under it folds: on its way there its box is another one, and he went nowhere.
      const arrow = await presses(p, 's7', 'by("s7").classList.add("turned"); by("fold").classList.add("shut")', ['r10', 'r8'])
      expect(arrow, 'an arrow that turns').toMatchObject({ went: [0, -204, 0], steps: 1, scrolled: 0 })
      await p.evaluate(() => { document.getElementById('fold')!.classList.remove('shut') })
      // With a key, and where the press draws anew what was hit of it.
      expect(await presses(p, 'b14', 'by("i14").replaceWith(Object.assign(document.createElement("i"), { textContent: "Row 14" })); by("r12").remove()', ['r15'], { how: 'key' }), 'with a key').toMatchObject({ ...stays, went: [0, 0], scrolled: -68 })
      expect(await presses(p, 'i15', 'by("i15").replaceWith(Object.assign(document.createElement("i"), { id: "i15", textContent: "Row 15" })); by("r11").remove()', ['r16']), 'drawn anew').toMatchObject({ went: [0, 0], scrolled: -68, room: 0 })
      // One that goes elsewhere itself is no measure: what is in view above it is.
      expect(await presses(p, 'b16', 'by("list").prepend(by("r16")); by("r13").remove()', ['f2', 'r10', 'r17']), 'it goes itself').toMatchObject({ went: [expect.any(Number), 0, 0, -136], scrolled: 68, room: 0 })
      // Long after the press it is as ever.
      expect(await presses(p, 'b17', 'by("r14").remove()', ['r10', 'r18'], { later: 1500 }), 'long after it').toMatchObject({ went: [-68, 0, -68], scrolled: 0 })
      // With what is under it going too, at the end of the list: room keeps it there. That goes with his next scroll, by as much, and moves nothing.
      expect(await presses(p, 'b28', 'by("r26").remove(); by("r29").remove()', ['r27'], { top: 9999 }), 'at the end').toMatchObject({ off: [], went: [0, 0], scrolled: -68, room: 68 })
      expect(await p.evaluate(async () => {
        const list = document.getElementById('list')!, { room, rests } = window as unknown as Bare, at = () => Math.round(document.getElementById('r27')!.getBoundingClientRect().top), is: string[] = []
        for (const by of [30, 60]) { const was = at(); list.scrollTop -= by; const now = at() - was; await rests(500); is.push(`${now} ${at() - was} room ${room(list)}`) }
        return is
      }), 'he scrolls away from it').toEqual(['30 30 room 38', '60 60 room 0'])
      // In a card at the top of the list there is no way up: it folds there as ever, by and by. Scrolled, it is as it will be at once.
      const top = await presses(p, 'b4', 'by("r2").remove()', ['r3', 'r7'], { top: 0 })
      expect(top, 'at the top').toMatchObject({ went: [-68, -68, -68], scrolled: 0, room: 0 })
      if (glides === 'r0') expect(top.steps, 'its card goes there').toBeGreaterThan(3)
      expect(await presses(p, 'b5', 'by("r3").remove()', ['r4', 'r7'], { top: 100 }), 'in its card').toMatchObject({ ...stays, went: [0, 0, 0], steps: 1, scrolled: -68 })
      // Near the top the list takes as much as it can. The rest it goes itself, from where he pressed it and only that way.
      for (const [id, goes, look] of [['b7', 'r6', ['r8', 'r9']], ['b1', 'r0', ['r4', 'r7']]] as const) {
        const near = await presses(p, id, `by("${goes}").remove()`, [...look], { top: 30 })
        expect(near, `near the top, ${goes} goes`).toMatchObject({ went: [-38, -38, -38], scrolled: -30, room: 0 })
        expect([Math.max(...near.off), Math.min(...near.off)], `on its way, ${goes} goes`).toEqual([expect.toSatisfy((off) => off <= 0), -38])
      }
    } finally { await p.context().close() }
  }
}, 120_000)

// Settings, Devices: "Make a code" became the code, and the group round it was held at its place as the line over it went. The page went up by
// that, and the code stood below what he saw.
check('a button drawn anew is still what he pressed; one that became something else is not, nor is what was round it', async () => {
  const p = await bare('button { height: 40px }', Array.from({ length: 30 }, (_, i) => `<div class="row" id="r${i}"><button id="b${i}">${i === 21 || i === 22 ? 'Rename' : `Row ${i}`}</button></div>`).join(''))
  const anew = (id: string) => `by("${id}").replaceWith(by("${id}").cloneNode(true))`
  try {
    expect(await presses(p, 'b13', `${anew('r13')}; by("r11").remove()`, ['r10', 'r14']), 'with its row').toMatchObject({ off: [], went: [0, 68, 0], scrolled: -68, room: 0 })
    expect(await presses(p, 'b17', 'by("b17").replaceWith(Object.assign(document.createElement("b"), { id: "b17", textContent: "ABC DEF" })); by("r15").remove()', ['r14', 'r18']), 'something else').toMatchObject({ went: [-68, 0, -68], scrolled: 0 })
    // Two of them say the same: which one was his cannot be told.
    expect(await presses(p, 'b21', `${anew('r21')}; ${anew('r22')}; by("r19").remove()`, ['r18', 'r23']), 'two alike').toMatchObject({ went: [-68, 0, -68], scrolled: 0 })
  } finally { await p.context().close() }
}, 60_000)

// (Its places in the app: made-whole.)
check('to what a press made the page sets out from where it stands, and it goes on as that gets taller on the way', async () => {
  const p = await bare('button { height: 40px }', Array.from({ length: 30 }, (_, i) => `<div class="row" id="r${i}"><button id="b${i}">Row ${i}</button></div>`).join(''))
  const makes = (speed: number, act: string) => `
    const made = Object.assign(document.createElement("div"), { id: "made" }), { play } = Animation.prototype
    Animation.prototype.play = function () { this.playbackRate = ${speed}; play.call(this) }
    by("made")?.remove(); made.style.height = "200px"; by("r20").after(made); ${act}; showWhole(made); Animation.prototype.play = play`
  const cut = () => p.evaluate(() => Math.round(document.getElementById('made')!.getBoundingClientRect().bottom - document.getElementById('list')!.getBoundingClientRect().bottom))
  try {
    expect(await presses(p, 'b20', makes(0.001, 'by("r2").remove()'), ['r15']), 'a row over what he sees goes').toMatchObject({ off: [], went: [0, 0], scrolled: -68 })
    expect(await cut(), 'it has only just set out').toBeGreaterThan(90)
    await presses(p, 'b20', makes(0.25, 'by("list").addEventListener("scroll", () => { made.style.height = "280px" }, { once: true })'))
    await expect.poll(cut, { message: 'it got taller', timeout: 10_000 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// "Earlier today" folds under what he pressed, and what stands below it is on its way up: drawn past the end, it still counted into the
// list's length. The room that holds him there got too small by that, and what he sees went down as it came, and back.
check('a little above the end of a list, what comes up under him takes nothing from the room that holds him there', async () => {
  const p = await bare('button { height: 40px }', Array.from({ length: 30 }, (_, i) => `<div class="row" id="r${i}"><button id="b${i}">Row ${i}</button></div>`).join(''))
  try {
    // It goes as far as 1570: he stands 40 px above that, and 68 go.
    expect(await presses(p, 'b25', 'by("r28").remove()', ['r24', 'r29'], { top: 1530 })).toMatchObject({ off: [], went: [0, 0, -68], scrolled: 0, room: 28 })
    // Once he goes, and not before, it goes with him.
    await p.evaluate(async () => { document.getElementById('list')!.scrollTop -= 10; await (window as unknown as Bare).rests(500) })
    expect(await p.evaluate(() => (window as unknown as Bare).room(document.getElementById('list')!))).toBe(18)
  } finally { await p.context().close() }
}, 60_000)

// Another day in Usage has less in it, and there the list is laid out before its change is heard of: by what the page measures as it is drawn,
// or by WebKit, once without the rows that came, as a container of the page (@container) is read first. All of it was in view then, and it
// was put to its top. That looked like a page that goes there itself, and the days went down from under his finger.
check('a list that has all in view after his press leaves what he pressed under his pointer, also where it was laid out before that was heard', async () => {
  const rows = (many: number) => Array.from({ length: many }, (_, i) => `<div class="row" id="r${i}"><button id="b${i}">Row ${i}</button></div>`).join('')
  const pixel = '#list { position: relative } #list::before { content: ""; position: absolute; top: 0; left: 0; width: 1px; height: calc(100% + 1px) }'
  const read = (p: Awaited<ReturnType<typeof bare>>) => p.evaluate(() => { const list = document.getElementById('list')!; return [list.scrollTop, (window as unknown as Bare).room(list)] })
  // Six rows are 438 px long, in a view of 500. What was thirty rows had its end out of his sight, and no room was made ready for it.
  for (const many of [10, 30]) for (const laid of ['', 'by("list").scrollHeight']) {
    // A computer's list has no pixel to scroll with all of it in view: laid out before, it is as if its page had sent it up.
    for (const gives of laid ? [true] : [true, false]) {
      const p = await bare(`button { height: 40px } ${gives ? pixel : ''}`, rows(many)), name = `${many} rows ${laid} ${gives}`
      try {
        expect(await presses(p, 'b3', `for (let i = 6; i < ${many}; i++) by("r" + i).remove(); ${laid}`, ['r5'], { top: 100 }), name).toMatchObject({ off: [], went: [0, 0], scrolled: 0, room: 162 })
        // The next day has as much in it as this one, in other rows.
        if (gives) expect(await presses(p, 'b3', 'by("r4").remove(); by("r5").remove(); by("list").scrollHeight; by("list").append(row("n4"), row("n5"))', ['r2'], { top: 100 }), name).toMatchObject({ off: [], went: [0, 0], scrolled: 0, room: 162 })
        // As he goes the room goes with him.
        await p.evaluate(async () => { document.getElementById('list')!.scrollTop = 0; await (window as unknown as Bare).rests(500) })
        expect(await read(p), name).toEqual([0, 0])
      } finally { await p.context().close() }
    }
  }
  // A page that sends its list up has its way, also where what he pressed is in it still.
  const p = await bare(`button { height: 40px } ${pixel}`, rows(10))
  try {
    expect(await presses(p, 'b3', 'for (const i of [6, 7, 8, 9]) by("r" + i).remove(); by("list").scrollTop = 0; by("list").scrollHeight', [], { top: 100 })).toMatchObject({ scrolled: -100, room: 0 })
  } finally { await p.context().close() }
}, 90_000)

// Where a login is saved (Usage) is a list of its own in a list. "Show less" at its foot has it end where it did and begin further
// down: it was taken for one that went there as a whole, and all of it flew up from under the pointer and came back.
check('a list in a list whose foot he presses stays there as rows of it go, and only what is over them comes down', async () => {
  const p = await bare('button { height: 40px }', rowsOf(9, 'a') + `<section id="inner">${rowsOf(4)}<div class="row" id="more"><button id="less">Show less</button></div></section>` + rowsOf(20, 'z'))
  try {
    await p.evaluate(() => { (window as unknown as { rowsGlide: (el: HTMLElement) => () => void }).rowsGlide(document.getElementById('inner')!) })
    expect(await presses(p, 'less', 'by("r2").remove(); by("r3").remove()', ['z0', 'r1', 'a8'])).toMatchObject({ off: [], went: [0, 0, 136, 136], scrolled: -136, room: 0 })
  } finally { await p.context().close() }
}, 60_000)

// Several things side by side (docs/compare.md). A narrow page shows all of them at one look, then any two next to each other, then
// each in full; a wide one has a column for each. What differs stands out, what is the same for all steps back.
// The page loads this file itself: a device may still hold a kit.js from before it.

import { vk } from './kit.js'

const text = (value, most) => (typeof value === 'string' ? value.trim().slice(0, most) : typeof value === 'number' ? String(value) : '')
const list = (value) => (Array.isArray(value) ? value : [])
const make = (tag, className, ...inside) => {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (tag === 'button') el.type = 'button'
  el.append(...inside.filter((x) => x !== null && x !== ''))
  return el
}
// The number a fact begins with, and what it counts: "€1,450 a month" is 1450 of "€ a", "4 min to Forum" is 4 of "min". No number
// in it: nothing. One that cannot be held against others, a number further in ("Line 4, 3 min") or one of two parts ("1 h 10
// min"): NaN.
const measure = (fact) => {
  if (!/\d/.test(fact)) return null
  const [, before, digits, unit = '', second] = /^\s*(?:(?:about|from|ca\.?|~)\s*)?([^\p{L}\d]*|[A-Z]{3}\s*|kr\.?\s*)(\d(?:[\d.,\u00a0\u202f ]*\d)?)\s*([^\s\d,;()]+)?(\s*\d)?/u.exec(fact) ?? []
  if (!digits || (second && /^\p{L}+\.?$/u.test(unit))) return { n: NaN }
  const bare = digits.replace(/[\s\u00a0\u202f]/g, '')
  return { n: Number((/^0[.,]/.test(bare) ? bare : bare.replace(/[.,](?=\d{3}(?!\d))/g, '')).replace(',', '.')), of: `${before.trim()} ${unit.toLowerCase().replace(/(\p{L}{2,})s$/u, '$1')}` }
}
const plain = (fact) => fact.toLowerCase().replace(/\s+/g, ' ')

/** What a page says, with only what can be drawn left in it. */
function readCompare(said) {
  // The hub keeps a page's pictures beside it: then they are addresses, no longer the data they came as.
  const drawn = (src) => typeof src === 'string' && /^(?:data:image\/|blob:|https?:|\/)/.test(src)
  const things = list(said?.things).slice(0, 8).flatMap((t) => {
    const name = text(t?.name, 80)
    if (!name) return []
    const facts = new Map(Object.entries(t.facts ?? {}).map(([k, v]) => [text(k, 40), text(v, 120)]).filter(([k, v]) => k && v))
    const pictures = list(t.pictures).flatMap((p) => { const src = typeof p === 'string' ? p : p?.src; return drawn(src) ? [{ src, caption: text(p?.caption, 80) }] : [] })
    const links = list(t.links).flatMap((l) => (/^https?:\/\//.test(l?.url ?? '') ? [{ label: text(l.label, 30) || new URL(l.url).hostname.replace(/^www\./, ''), url: l.url }] : []))
    const place = text(t.place, 200)
    if (place && !links.some((l) => /google\.[a-z.]+\/maps|maps\.(?:google|app)/.test(l.url))) links.push({ label: 'Google Maps', url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}` })
    return [{ name, facts, pictures, links, place, good: text(t.good, 200), bad: text(t.bad, 200), pick: t.pick === true }]
  })
  const told = list(said?.facts).map((f) => (typeof f === 'string' ? { name: text(f, 40) } : { name: text(f?.name, 40), best: f?.best })).filter((f) => f.name)
  for (const t of things) for (const name of t.facts.keys()) if (!told.some((f) => f.name === name)) told.push({ name })
  const facts = told.flatMap(({ name, best }) => {
    const values = things.map((t) => t.facts.get(name) ?? '')
    if (!values.some(Boolean)) return []
    const same = things.length > 1 && values.every((v) => plain(v) === plain(values[0]))
    // The best is marked only where all count the same thing: 900 m is not more than 1.2 km.
    const all = values.map(measure), known = all.filter(Boolean).map((m) => m.n), one = new Set(all.filter(Boolean).map((m) => m.of)).size === 1
    const top = same || known.length < 2 || !one ? NaN : best === 'low' ? Math.min(...known) : best === 'high' ? Math.max(...known) : NaN
    return [{ name, values, same, best: all.map((m) => m?.n === top) }]
  })
  // Put together from the tiles of a map, once, where the page was made: [left, top, picture] and [left, top, which thing].
  const size = said?.area, area = size?.w > 0 && size.h > 0 && list(size.tiles).length ? { w: size.w, h: size.h, tiles: list(size.tiles).filter(([, , src]) => drawn(src)), marks: list(size.marks).filter(([, , i]) => things[i]) } : null
  return { title: text(said?.title, 120), note: text(said?.note, 400), area, things, differ: facts.filter((f) => !f.same), same: facts.filter((f) => f.same) }
}

const open = (url) => void (window.parent === window ? window.open(url, '_blank', 'noopener') : vk.openLink(url))

function drawCompare(target, said) {
  const c = readCompare(said)
  if (!c.things.length) throw new Error('nothing to compare')
  const root = make('div', 'vk-compare')
  // A picture opens among those of its own thing, not among all of the page.
  root.setAttribute('data-vk-no-zoom', '')
  const called = (t, p) => [t.name, p.caption || (t.pictures.length > 1 ? `${t.pictures.indexOf(p) + 1} of ${t.pictures.length}` : '')].filter(Boolean).join(' · ')
  const picture = (t, p, small) => {
    const img = Object.assign(new Image(), { src: p.src, alt: called(t, p), loading: small ? 'lazy' : 'eager', decoding: 'async', className: 'vk-cmp-pic vk-zoomable', tabIndex: 0 })
    const show = () => { const all = t.pictures.filter((x) => !x.lost); vk.viewer(all.map((x) => ({ src: x.src, caption: called(t, x) })), all.indexOf(p)) }
    img.onclick = show
    img.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show() } }
    // One that does not come says so in its place.
    img.onload = () => { p.lost = false }
    img.onerror = () => { p.lost = true; img.replaceWith(make('span', 'vk-cmp-pic vk-cmp-lost', 'Not loaded')) }
    return img
  }
  const value = (f, i) => make('span', f.values[i] ? (f.best[i] ? 'vk-cmp-best' : '') : 'vk-cmp-none', f.values[i] || 'Not said')
  // Its number: on the picture of the area, on its pictures beside another's, and where a long name is cut.
  const n = (i) => make('span', 'vk-cmp-n', String(i + 1))
  const area = () => {
    if (!c.area) return null
    const { w, h, tiles, marks } = c.area, at = (el, x, y) => { el.style.left = `${(x / w) * 100}%`; el.style.top = `${(y / h) * 100}%`; return el }
    const ground = make('div', 'vk-cmp-area', ...tiles.map(([x, y, src]) => at(Object.assign(new Image(), { src, alt: '', draggable: false }), x, y)), ...marks.map(([x, y, i]) => at(n(i), x, y)))
    ground.style.aspectRatio = `${w} / ${h}`
    ground.style.setProperty('--vk-cmp-tile', `${(256 / w) * 100}%`)
    ground.setAttribute('role', 'img')
    ground.setAttribute('aria-label', `Where they are: ${marks.map(([, , i]) => `${i + 1} ${c.things[i].name}`).join(', ')}`)
    const credit = make('button', 'vk-cmp-credit', '© OpenStreetMap contributors')
    credit.onclick = () => open('https://www.openstreetmap.org/copyright')
    return make('div', 'vk-cmp-where', ground, credit)
  }
  const pick = (t) => (t.pick ? make('span', 'vk-badge vk-badge-ok', 'My pick') : null)
  const acts = (t) => {
    const row = make('div', 'vk-cmp-acts')
    for (const l of t.links) { const b = make('button', 'vk-btn', l.label); b.onclick = () => open(l.url); row.append(b) }
    const ask = make('button', 'vk-btn', 'Ask')
    ask.dataset.vkMessage = `About ${t.name}: `
    row.append(ask)
    return row
  }
  const same = () => (c.same.length ? make('p', 'vk-cmp-same', `The same for all: ${c.same.map((f) => `${f.name} ${f.values[0]}`).join(' · ')}`) : null)

  const words = (t) => [t.good ? make('p', 'vk-cmp-good', t.good) : null, t.bad ? make('p', 'vk-cmp-bad', t.bad) : null]
  // Pictures of the same kind go next to each other, those without a name in the order they come.
  const kinds = (things) => {
    const named = [...new Set(things.flatMap((t) => t.pictures.map((p) => p.caption)))].map((caption) => things.map((t) => t.pictures.filter((p) => p.caption === caption)))
    return named.sort((a, b) => b.filter((x) => x.length).length - a.filter((x) => x.length).length)
  }

  function narrow() {
    const go = (el) => el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })
    const sections = c.things.map((t, i) => make('section', 'vk-cmp-thing',
      make('h2', '', n(i), ' ', t.name, ' ', pick(t)),
      t.pictures.length ? make('div', 'vk-cmp-strip', ...t.pictures.map((p, k) => picture(t, p, k > 1))) : null,
      ...words(t),
      make('dl', 'vk-cmp-facts', ...c.differ.flatMap((f) => [make('dt', '', f.name), make('dd', '', value(f, i))])), acts(t)))

    // All of them: as many facts as the width holds, the rest is further down.
    const first = c.differ.slice(0, 4), glance = make('div', 'vk-cmp-glance')
    // Each as wide as its longest word asks, a short value being one word: "Frederiksberg" beside "88 m²" is not broken.
    const asks = (said) => said.length <= 10 ? said.length : Math.max(...said.split(/\s+/).map((w) => w.length))
    glance.style.setProperty('--vk-cmp-cols', first.map((f) => `minmax(0, ${Math.min(14, Math.max(6, ...[f.name, ...f.values].map(asks)))}fr)`).join(' '))
    glance.append(make('div', 'vk-cmp-line vk-cmp-labels', ...first.map((f) => make('span', '', f.name))))
    for (const [i, t] of c.things.entries()) {
      const p = t.pictures[0]
      const row = make('button', 'vk-cmp-row',
        make('span', 'vk-cmp-head', p ? Object.assign(new Image(), { src: p.src, alt: '', onerror() { this.remove() } }) : null, make('span', '', make('span', 'vk-cmp-name', n(i), ' ', make('b', '', t.name), ' ', pick(t)), t.good ? make('span', 'vk-cmp-good', t.good) : null, t.bad ? make('span', 'vk-cmp-bad', t.bad) : null)),
        make('span', 'vk-cmp-line', ...first.map((f) => value(f, i))))
      row.onclick = () => go(sections[i])
      glance.append(row)
    }

    // Any two of them.
    const both = make('section', 'vk-cmp-both'), picks = c.things.flatMap((t, i) => (t.pick ? [i] : [])), two = [...picks, ...c.things.keys()].filter((x, i, all) => all.indexOf(x) === i).slice(0, 2)
    const rows = make('div', 'vk-cmp-rows')
    const selects = two.map((at, side) => {
      const select = make('select', 'vk-select', ...c.things.map((t, i) => Object.assign(make('option', '', `${i + 1}  ${t.name}`), { value: String(i) })))
      select.setAttribute('aria-label', side ? 'Second' : 'First')
      select.value = String(at)
      select.onchange = () => {
        const now = Number(select.value)
        // The one that stands on the other side changes places with it.
        if (two[1 - side] === now) { two[1 - side] = two[side]; selects[1 - side].value = String(two[side]) }
        two[side] = now
        pair()
      }
      return select
    })
    // Of two there is nothing to choose.
    const heads = c.things.length > 2 ? selects : two.map((i) => make('b', '', n(i), ' ', c.things[i].name))
    const pair = () => {
      const [a, b] = two.map((i) => c.things[i]), line = (name, x, y, className) => make('div', `vk-cmp-two ${className ?? ''}`, name ? make('small', '', name) : null, make('div', '', x), make('div', '', y))
      const facts = c.differ.filter((f) => plain(f.values[two[0]]) !== plain(f.values[two[1]])), alike = c.differ.filter((f) => !facts.includes(f) && f.values[two[0]])
      rows.replaceChildren(
        ...(a.good || b.good ? [line('For', a.good, b.good)] : []), ...(a.bad || b.bad ? [line('Against', a.bad, b.bad)] : []),
        ...facts.map((f) => line(f.name, value(f, two[0]), value(f, two[1]))),
        ...(alike.length ? [make('p', 'vk-cmp-same', `Both: ${alike.map((f) => `${f.name} ${f.values[two[0]]}`).join(' · ')}`)] : []),
        ...kinds([a, b]).flatMap(([x, y]) => Array.from({ length: Math.max(x.length, y.length) }, (_, k) => line(k ? '' : (x[0] ?? y[0]).caption, ...[[a, x], [b, y]].map(([t, of]) => (of[k] ? make('span', 'vk-cmp-of', picture(t, of[k], true), n(c.things.indexOf(t))) : k ? '' : make('span', 'vk-cmp-none', 'No picture')))))))
    }
    pair()
    both.append(make('h2', '', 'Two side by side'), make('div', 'vk-cmp-selects', ...heads), rows)

    const top = make('div', 'vk-cmp-top', c.title ? make('h1', '', c.title) : null, c.note ? make('p', 'vk-muted', c.note) : null)
    const parts = [['All', top], ...(c.things.length > 1 ? [['Two side by side', both]] : []), ...c.things.map((t, i) => [t.name, sections[i]])]
    const bar = make('nav', 'vk-cmp-bar'), chips = parts.map(([label, to]) => { const b = make('button', '', label); b.onclick = () => go(to); bar.append(b); return b })
    root.append(top, glance, ...[same(), area()].filter(Boolean), bar, ...parts.slice(1).map(([, to]) => to))
    // The bar says which one is being read.
    let on = -1
    const read = () => {
      const line = bar.getBoundingClientRect().bottom + 40, now = parts.slice(1).findLastIndex(([, s]) => s.getBoundingClientRect().top <= line) + 1
      if (now === on) return
      on = now
      chips.forEach((b, i) => b.toggleAttribute('data-on', i === now))
      const b = chips[now]
      bar.scrollTo({ left: b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' })
    }
    document.addEventListener('scroll', read, { passive: true })
    read()
    return () => document.removeEventListener('scroll', read)
  }

  function wide() {
    const table = make('table', 'vk-cmp-wide')
    const row = (label, className, cell) => { const tr = make('tr', className, make('th', '', label), ...c.things.map((t, i) => make('td', '', cell(t, i)))); table.append(tr); return tr }
    row('', 'vk-cmp-names', (t, i) => make('div', '', n(i), ' ', t.name, ' ', pick(t)))
    if (c.things.some((t) => t.pictures.length)) row('', '', (t) => make('div', 'vk-cmp-tiles', ...t.pictures.map((p, i) => picture(t, p, i > 6))))
    if (c.things.some((t) => t.good)) row('For', 'vk-cmp-says', (t) => t.good)
    if (c.things.some((t) => t.bad)) row('Against', '', (t) => t.bad)
    for (const f of c.differ) row(f.name, '', (_, i) => value(f, i))
    row('', '', acts)
    table.style.setProperty('--vk-cmp-n', String(c.things.length))
    const frame = make('div', 'vk-cmp-scroll', table)
    root.append(make('div', 'vk-cmp-top', c.title ? make('h1', '', c.title) : null, c.note ? make('p', 'vk-muted', c.note) : null), frame, ...[same(), area()].filter(Boolean))
    // With room for every column the names stay in view; else the table slides sideways in its frame, and they go with it.
    const fit = new ResizeObserver(() => frame.toggleAttribute('data-fits', table.offsetWidth <= frame.clientWidth))
    fit.observe(frame)
    return () => fit.disconnect()
  }

  const room = matchMedia('(min-width: 760px)')
  let stop = () => {}
  const draw = () => { stop(); root.replaceChildren(); stop = room.matches ? wide() : narrow(); vk.init(root) }
  room.addEventListener('change', draw)
  draw()
  target.replaceChildren(root)
}

// The page has a line of its own for when nothing here runs at all; it comes into view by itself after a while.
const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL('compare.css', import.meta.url).href })
const ready = new Promise((done) => { css.onload = css.onerror = done })
const nodes = document.querySelectorAll('script[data-vk-compare]')
if (nodes.length) document.head.append(css)
for (const node of nodes) {
  const line = node.nextElementSibling?.matches('[data-vk-compare-else]') ? node.nextElementSibling : make('p', 'vk-muted'), place = make('div')
  try {
    const said = JSON.parse(node.textContent)
    await ready
    // On the page before it is drawn: the kit locks what an earlier version may not ask.
    node.after(place)
    drawCompare(place, said)
    line.remove()
  } catch (error) {
    console.error(error)
    place.remove()
    line.textContent = 'This comparison is damaged and cannot be drawn. Ask for it again in the chat.'
    line.style.animation = 'none'
    if (!line.isConnected) node.after(line)
  }
}

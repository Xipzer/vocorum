#!/usr/bin/env node
// Compares two style snapshots (tests/style-snapshot.browser.test.ts), taken before and after a change
// to the stylesheets that must draw nothing differently:
//   node scripts/style-snapshot-diff.mjs <dir A> <dir B> [--out report.md] [--common] [--lines <n>]
// Per scene, size and theme: the elements only in A or only in B (by key), and for the elements in
// both every property that differs, with both values, and every box that differs by more than 0.01px.
// The same difference in many dumps is one line with a count; elements that differ only in their
// place among like siblings (:nth) are one line too. Exit code 1 on any difference, 0 on none.
// --common compares only the dumps both folders hold (a narrowed run against a full one); without it
// a dump in one folder only is a difference. --lines: how many lines of each kind the terminal shows
// (60; the report given with --out holds them all).

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const args = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1] ?? '' }
const outFile = flag('--out')
const lines = Number(flag('--lines') ?? 60)
const common = args.includes('--common') && Boolean(args.splice(args.indexOf('--common'), 1))
const [dirA, dirB] = args
if (!dirA || !dirB || args.length !== 2) {
  console.error('usage: node scripts/style-snapshot-diff.mjs <dir A> <dir B> [--out report.md] [--common] [--lines <n>]')
  process.exit(2)
}

const dumpsIn = (dir) => new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.json.gz')).map((f) => f.slice(0, -'.json.gz'.length)))
const read = (dir, name) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, `${name}.json.gz`))).toString('utf8'))

// A dump as a map from key to element: the key is the path of segments from the root.
function index(dump) {
  const keys = []
  const elements = new Map()
  for (const [parent, segment, style, vars, x, y, w, h, pseudos = []] of dump.elements) {
    let key = parent < 0 ? segment : `${keys[parent]} > ${segment}`
    // Siblings of one name carry :nth, so a key is met once; a counter if one ever is not.
    for (let n = 2, base = key; elements.has(key); n++) key = `${base}#${n}`
    keys.push(key)
    const parts = new Map()
    for (let i = 0; i < pseudos.length; i += 3) parts.set(pseudos[i], [pseudos[i + 1], pseudos[i + 2]])
    elements.set(key, { style, vars, box: [x, y, w, h], parts })
  }
  return elements
}

// The properties that differ between two interned styles, each pair of styles worked out once per dump.
function differ(a, b) {
  const styles = new Map(), vars = new Map()
  const sameProps = a.props.length === b.props.length && a.props.every((p, i) => p === b.props[i])
  const named = (dump, style) => new Map(dump.props.map((p, i) => [p, dump.values[dump.styles[style][i]]]))
  const varsOf = (dump, id) => { const m = new Map(); const list = dump.vars[id]; for (let i = 0; i < list.length; i += 2) m.set(dump.values[list[i]], dump.values[list[i + 1]]); return m }
  const between = (ma, mb) => {
    const found = []
    for (const [name, va] of ma) if (mb.get(name) !== va) found.push([name, va, mb.has(name) ? mb.get(name) : '(not set)'])
    for (const [name, vb] of mb) if (!ma.has(name)) found.push([name, '(not set)', vb])
    return found
  }
  return {
    style(sa, sb) {
      const key = sa * 1e6 + sb
      let found = styles.get(key)
      if (!found) {
        if (sameProps) {
          found = []
          const la = a.styles[sa], lb = b.styles[sb]
          for (let i = 0; i < la.length; i++) if (a.values[la[i]] !== b.values[lb[i]]) found.push([a.props[i], a.values[la[i]], b.values[lb[i]]])
        } else found = between(named(a, sa), named(b, sb))
        styles.set(key, found)
      }
      return found
    },
    vars(va, vb) {
      const key = va * 1e6 + vb
      let found = vars.get(key)
      if (!found) vars.set(key, (found = between(varsOf(a, va), varsOf(b, vb))))
      return found
    },
    count: (dump, style, vars) => dump.props.length + dump.vars[vars].length / 2,
  }
}

const inA = dumpsIn(dirA), inB = dumpsIn(dirB)
const names = [...new Set([...inA, ...inB])].sort()
const total = { dumps: 0, elements: 0, values: 0, properties: 0, boxes: 0, onlyA: 0, onlyB: 0, missing: 0 }
const perDump = []
// One line per difference, whatever the number of dumps and of like siblings it is in.
const groups = { property: new Map(), box: new Map(), only: new Map() }
const anyNth = (key) => key.replace(/:nth\(\d+\)/g, ':nth(*)')
function note(kind, line, dump, key) {
  let g = groups[kind].get(line)
  if (!g) groups[kind].set(line, (g = { dumps: new Set(), keys: new Set(), n: 0 }))
  g.dumps.add(dump)
  g.keys.add(key)
  g.n++
}
const missing = []

for (const name of names) {
  if (!inA.has(name) || !inB.has(name)) {
    if (!common) { missing.push(`${name}: only in ${inA.has(name) ? 'A' : 'B'}`); total.missing++ }
    continue
  }
  const a = read(dirA, name), b = read(dirB, name)
  const ea = index(a), eb = index(b)
  const d = differ(a, b)
  const row = { name, elements: 0, values: 0, properties: 0, boxes: 0, onlyA: 0, onlyB: 0 }
  for (const [key, x] of ea) {
    const y = eb.get(key)
    if (!y) { row.onlyA++; note('only', `only in A: ${anyNth(key)}`, name, key); continue }
    row.elements++
    row.values += 4 + d.count(a, x.style, x.vars)
    const moved = x.box.map((v, i) => y.box[i] - v)
    if (moved.some((v) => Math.abs(v) > 0.01 + 1e-9)) {
      row.boxes++
      note('box', `${anyNth(key)} { box: x ${x.box[0]}, y ${x.box[1]}, ${x.box[2]} × ${x.box[3]} -> x ${y.box[0]}, y ${y.box[1]}, ${y.box[2]} × ${y.box[3]} }`, name, key)
    }
    for (const [prop, va, vb] of [...d.style(x.style, y.style), ...d.vars(x.vars, y.vars)]) { row.properties++; note('property', `${anyNth(key)} { ${prop}: ${va} -> ${vb} }`, name, key) }
    for (const part of new Set([...x.parts.keys(), ...y.parts.keys()])) {
      const px = x.parts.get(part), py = y.parts.get(part)
      if (!px || !py) { row.properties++; note('property', `${anyNth(key)}${part} { only in ${px ? 'A' : 'B'} }`, name, key); continue }
      row.values += d.count(a, px[0], px[1])
      for (const [prop, va, vb] of [...d.style(px[0], py[0]), ...d.vars(px[1], py[1])]) { row.properties++; note('property', `${anyNth(key)}${part} { ${prop}: ${va} -> ${vb} }`, name, key) }
    }
  }
  for (const key of eb.keys()) if (!ea.has(key)) { row.onlyB++; note('only', `only in B: ${anyNth(key)}`, name, key) }
  perDump.push(row)
  total.dumps++
  for (const k of ['elements', 'values', 'properties', 'boxes', 'onlyA', 'onlyB']) total[k] += row[k]
}

const differences = total.properties + total.boxes + total.onlyA + total.onlyB + total.missing
// "chat.desktop.dark, chat.phone-440.dark" said short: the dumps a line is in, by scene.
function where(dumps) {
  const list = [...dumps].sort()
  return list.length <= 4 ? list.join(', ') : `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`
}
function section(title, map) {
  const sorted = [...map].sort((x, y) => y[1].dumps.size - x[1].dumps.size || y[1].n - x[1].n || (x[0] < y[0] ? -1 : 1))
  return { title, rows: sorted.map(([line, g]) => `${line}  [${g.dumps.size} dump${g.dumps.size === 1 ? '' : 's'}${g.keys.size > 1 ? `, ${g.keys.size} elements` : ''}: ${where(g.dumps)}]`) }
}
const sections = [section('Properties that differ', groups.property), section('Elements in one snapshot only', groups.only), section('Boxes that differ by more than 0.01px', groups.box)]
const table = [
  '| | |',
  '|---|---:|',
  `| Dumps compared (scene, size, theme) | ${total.dumps} |`,
  `| Elements compared | ${total.elements} |`,
  `| Values compared | ${total.values} |`,
  `| Properties that differ | ${total.properties} (${groups.property.size} distinct) |`,
  `| Boxes that differ | ${total.boxes} (${groups.box.size} distinct) |`,
  `| Elements only in A | ${total.onlyA} |`,
  `| Elements only in B | ${total.onlyB} |`,
  `| Dumps in one snapshot only | ${total.missing} |`,
  `| **Differences** | **${differences}** |`,
]
const report = (limit) => [
  `# Style snapshot: ${dirA} (A) against ${dirB} (B)`,
  '',
  ...table,
  '',
  ...(missing.length ? ['## Dumps in one snapshot only', '', ...missing.slice(0, limit), ...(missing.length > limit ? [`… ${missing.length - limit} more`] : []), ''] : []),
  ...sections.flatMap(({ title, rows }) => (rows.length ? [`## ${title}`, '', ...rows.slice(0, limit), ...(rows.length > limit ? [`… ${rows.length - limit} more`] : []), ''] : [])),
  ...(differences ? ['## Dumps with differences', '', '| Dump | Properties | Boxes | Only in A | Only in B |', '|---|---:|---:|---:|---:|', ...perDump.filter((r) => r.properties + r.boxes + r.onlyA + r.onlyB).slice(0, limit === Infinity ? Infinity : Math.max(limit, 20)).map((r) => `| ${r.name} | ${r.properties} | ${r.boxes} | ${r.onlyA} | ${r.onlyB} |`), ''] : []),
].join('\n')

console.log(report(lines))
if (outFile) fs.writeFileSync(outFile, report(Infinity) + '\n')
process.exit(differences ? 1 : 0)

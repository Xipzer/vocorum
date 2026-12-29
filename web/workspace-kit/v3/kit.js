// Vocorum Workspace kit v3: sortable tables, small SVG charts, Briefings and the
// bridge to the Workspace. No dependencies and no network. Import it as a module:
//   <script type="module">import { vk } from '/kit/v3/kit.js'</script>
// or load it with <script type="module" src="/kit/v3/kit.js"> and use window.vk.

import { bindPictures, openViewer } from './viewer.js'
import { answered, answersOf, askItems, asks, barSection, carryPicks, checkBriefing, marks, NEWEST_ONLY, tally } from './briefing.js?parts'

const SVG = 'http://www.w3.org/2000/svg'
const PROTOCOL = '2026-01-26'
const ACTION_LIMIT = 2048
const REPLY_WAIT = 15000
const INIT_WAIT = 3000
const THEMES = ['vocorum', 'light', 'ash', 'dark', 'onyx']

// ===== Bridge: a subset of MCP Apps over postMessage (JSON-RPC 2.0), plus vocorum/action.

const host = window.parent && window.parent !== window ? window.parent : null
const pending = new Map()
let nextId = 1
let context = {}
const contextListeners = new Set()

function post(message) {
  if (!host) return false
  try {
    host.postMessage(message, '*')
    return true
  } catch {
    return false
  }
}

// Resolves to { ok: true, result } or { ok: false, error }; never throws and never waits forever.
function request(method, params, wait = REPLY_WAIT) {
  if (!host) return Promise.resolve({ ok: false, error: 'No Workspace is listening.' })
  const id = `vk-${nextId++}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve({ ok: false, error: 'The Workspace did not answer.' })
    }, wait)
    pending.set(id, (reply) => {
      clearTimeout(timer)
      resolve(reply)
    })
    if (!post({ jsonrpc: '2.0', id, method, params })) {
      pending.delete(id)
      clearTimeout(timer)
      resolve({ ok: false, error: 'Could not reach the Workspace.' })
    }
  })
}

function notify(method, params) {
  post({ jsonrpc: '2.0', method, params })
}

function applyContext(next) {
  if (!next || typeof next !== 'object') return
  context = { ...context, ...next }
  const theme = next.theme
  // The app's own theme ids (v2 on; v1 kept the older words dark and og). One this kit has no
  // sheet for draws as ours.
  if (typeof theme === 'string') document.documentElement.dataset.theme = THEMES.includes(theme) ? theme : 'vocorum'
  if (next.workspace !== undefined) lockOlder()
  if (Array.isArray(next.tips)) openViewer.tip = { due: next.tips.includes('viewer-zoom'), tell: (done) => void request('vocorum/tip', { id: 'viewer-zoom', done }) }
  for (const listener of contextListeners) {
    try {
      listener(context)
    } catch (error) {
      console.error(error)
    }
  }
}

window.addEventListener('message', (event) => {
  if (!host || event.source !== host) return
  const message = event.data
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return
  if (message.method === undefined && pending.has(message.id)) {
    const settle = pending.get(message.id)
    pending.delete(message.id)
    settle(message.error ? { ok: false, error: String(message.error.message ?? message.error) } : { ok: true, result: message.result ?? {} })
    return
  }
  if (message.method === 'ui/notifications/host-context-changed') applyContext(message.params)
  else if (message.method === 'ui/resource-teardown' && message.id !== undefined) post({ jsonrpc: '2.0', id: message.id, result: {} })
  else if (message.method === 'ping' && message.id !== undefined) post({ jsonrpc: '2.0', id: message.id, result: {} })
})

let ready
function connect() {
  ready ??= host
    ? request('ui/initialize', {
        appInfo: { name: document.title || 'Workspace page', version: 'vocorum-kit-v3' },
        appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
        protocolVersion: PROTOCOL,
      }, INIT_WAIT).then((reply) => {
        if (reply.ok) {
          applyContext(reply.result.hostContext)
          notify('ui/notifications/initialized', {})
        }
        return reply
      })
    : Promise.resolve({ ok: false, error: 'No Workspace is listening.' })
  return ready
}

function byteLength(text) {
  return new TextEncoder().encode(text).length
}

/** Sends a named action with a little JSON data (at most 2 KB) to the agent that wrote the page. */
function send(name, data = {}) {
  if (typeof name !== 'string' || !name.trim()) return Promise.resolve({ ok: false, error: 'An action needs a name.' })
  let json
  try {
    json = JSON.stringify(data ?? {})
  } catch {
    return Promise.resolve({ ok: false, error: 'The data is not JSON.' })
  }
  if (byteLength(json) > ACTION_LIMIT) return Promise.resolve({ ok: false, error: 'The data is over 2 KB.' })
  return connect().then(() => request('vocorum/action', { name, data: JSON.parse(json) }))
}

/** Puts text into the person's message box (prefixed with the page's name by the Workspace); they press Send. */
function message(text) {
  if (typeof text !== 'string' || !text.trim()) return Promise.resolve({ ok: false, error: 'The message is empty.' })
  return connect().then(() => request('ui/message', { role: 'user', content: [{ type: 'text', text }] }))
}

/** Asks the Workspace to open a link outside the page; it asks the person first. */
function openLink(url) {
  return connect().then(() => request('ui/open-link', { url: String(url) }))
}

/** Asks the Workspace to show the newest version of this page. */
function openNewest() {
  return connect().then(() => request('vocorum/open-newest', {}))
}

// An earlier version of a page: the Workspace says which one it shows and which is the newest.
// Only the newest may ask its agent, so here every control that would ask is off, and says why.
const OLDER = NEWEST_ONLY
const older = () => {
  const w = context.workspace
  return Boolean(w && typeof w.v === 'number' && typeof w.newest === 'number' && w.v < w.newest)
}

function lockOlder(root = document) {
  const off = older()
  for (const node of root.querySelectorAll('[data-vk-action], form[data-vk-action] button[type="submit"], form[data-vk-action] button:not([type])')) {
    if (!(node instanceof HTMLButtonElement || node instanceof HTMLInputElement)) continue
    if (off && !node.hasAttribute('data-vk-older')) {
      node.setAttribute('data-vk-older', node.disabled ? 'was' : '')
      node.disabled = true
      node.title = OLDER
    } else if (!off && node.hasAttribute('data-vk-older')) {
      node.disabled = node.getAttribute('data-vk-older') === 'was'
      node.removeAttribute('data-vk-older')
      if (node.title === OLDER) node.removeAttribute('title')
    }
  }
  for (const one of briefings) one.redraw()
}

/** Calls back with the host's context (theme, display mode, size) now and whenever it changes. */
function onContext(listener) {
  contextListeners.add(listener)
  if (Object.keys(context).length) listener(context)
  return () => contextListeners.delete(listener)
}

// ===== Sortable tables

function cellKey(cell) {
  if (!cell) return ''
  return cell.dataset.sort ?? cell.textContent.trim()
}

function asNumber(text) {
  if (text === '') return null
  const cleaned = text
    .replace(/[\s,_£$€¥%]/g, '')
    .replace(/(?<=\d)[a-zµ]+$/i, '')
    .replace(/^\((.*)\)$/, '-$1')
    .replace(/^[+−]/, (sign) => (sign === '−' ? '-' : ''))
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(cleaned)) return null
  const value = Number(cleaned)
  return Number.isFinite(value) ? value : null
}

function sortTable(table, column, direction) {
  const body = table.tBodies[0]
  if (!body) return
  const header = table.tHead?.rows[0]?.cells[column]
  const rows = [...body.rows]
  const keys = rows.map((row) => cellKey(row.cells[column]))
  const numeric = header?.classList.contains('vk-num') || header?.dataset.type === 'number' || keys.every((key) => key === '' || asNumber(key) !== null)
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const order = rows.map((row, index) => ({ row, index, key: keys[index] }))
  const sign = direction === 'descending' ? -1 : 1
  order.sort((a, b) => {
    if (a.key === '' && b.key !== '') return 1
    if (b.key === '' && a.key !== '') return -1
    let diff
    if (numeric) diff = (asNumber(a.key) ?? 0) - (asNumber(b.key) ?? 0)
    else diff = collator.compare(a.key, b.key)
    return diff ? diff * sign : a.index - b.index
  })
  body.append(...order.map((entry) => entry.row))
  for (const cell of table.tHead?.rows[0]?.cells ?? []) {
    if (cell.cellIndex === column) cell.setAttribute('aria-sort', direction)
    else cell.removeAttribute('aria-sort')
  }
}

/** Makes a table sortable by clicking its column headers. Safe to call twice. */
function sortable(table) {
  if (!(table instanceof HTMLTableElement) || table.dataset.vkSortable === 'on') return
  const headers = table.tHead?.rows[0]?.cells
  if (!headers) return
  table.dataset.vkSortable = 'on'
  table.classList.add('vk-sortable')
  for (const th of headers) {
    if (th.dataset.sortable === 'false') continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'vk-sort'
    button.append(...th.childNodes)
    th.append(button)
    button.addEventListener('click', () => {
      const next = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : th.getAttribute('aria-sort') === 'descending' ? 'ascending' : th.classList.contains('vk-num') ? 'descending' : 'ascending'
      sortTable(table, th.cellIndex, next)
    })
  }
}

// ===== Charts

function el(name, attributes = {}, parent) {
  const node = document.createElementNS(SVG, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  parent?.append(node)
  return node
}

function niceStep(span, count) {
  const raw = span / Math.max(1, count)
  const power = 10 ** Math.floor(Math.log10(raw))
  const unit = raw / power
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power
}

function scale(values, zero) {
  let min = Math.min(...values)
  let max = Math.max(...values)
  if (zero) {
    min = Math.min(0, min)
    max = Math.max(0, max)
  }
  if (min === max) {
    max = min + 1
    if (!zero) min -= 1
  }
  const step = niceStep(max - min, 4)
  const low = Math.floor(min / step) * step
  const high = Math.ceil(max / step) * step
  const ticks = []
  for (let value = low; value <= high + step / 2; value += step) ticks.push(Number(value.toPrecision(12)))
  return { low, high, ticks }
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

/**
 * Draws a bar or line chart into `target` (an element or a selector) and redraws it when it resizes.
 * spec: { type: 'bar' | 'line', labels: string[], series: [{ name, values: number[] }] (up to 3),
 *         height?: number, format?: (value) => string, axisFormat?: (value) => string, title?: string }
 */
function chart(target, spec) {
  const root = typeof target === 'string' ? document.querySelector(target) : target
  if (!root) throw new Error(`vk.chart: nothing matches ${target}`)
  const type = spec.type === 'line' ? 'line' : 'bar'
  const labels = (spec.labels ?? []).map(String)
  const series = (spec.series ?? []).slice(0, 3).map((entry, index) => ({ name: String(entry.name ?? `Series ${index + 1}`), values: labels.map((_, at) => Number(entry.values?.[at])) }))
  /** Its name beside its colour, in the legend and in the tip. */
  const keyOf = (entry, index) => {
    const key = document.createElement('span')
    key.className = `vk-chart-key vk-s${index + 1}`
    const name = document.createElement('span')
    name.textContent = entry.name
    key.append(name)
    return key
  }
  const format = spec.format ?? ((value) => plain.format(value))
  const axisFormat = spec.axisFormat ?? ((value) => (Math.abs(value) >= 10000 ? compact.format(value) : plain.format(value)))
  const height = spec.height ?? 220
  root.classList.add('vk-chart')
  root.dataset.vkChartType = type
  root.replaceChildren()
  const svg = el('svg', { role: 'img', 'aria-label': spec.title ?? `${type === 'bar' ? 'Bar' : 'Line'} chart of ${series.map((s) => s.name).join(', ')}` }, root)
  const tip = document.createElement('div')
  tip.className = 'vk-chart-tip'
  tip.hidden = true
  root.append(tip)
  if (series.length > 1) {
    const legend = document.createElement('div')
    legend.className = 'vk-chart-legend'
    series.forEach((entry, index) => legend.append(keyOf(entry, index)))
    root.append(legend)
  }
  const finite = series.flatMap((entry) => entry.values.filter(Number.isFinite))
  const { low, high, ticks } = scale(finite.length ? finite : [0], type === 'bar' || spec.zero === true)

  let hover = -1
  let geometry
  function draw() {
    const width = Math.max(200, Math.round(root.clientWidth))
    svg.replaceChildren()
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    svg.setAttribute('height', String(height))
    const left = 8 + Math.max(...ticks.map((tick) => axisFormat(tick).length)) * 6.6
    const top = 8
    const bottom = 24
    const plotW = Math.max(10, width - left - 8)
    const plotH = height - top - bottom
    const y = (value) => top + plotH - ((value - low) / (high - low || 1)) * plotH
    for (const tick of ticks) {
      const at = Math.round(y(tick)) + 0.5
      el('line', { class: tick === 0 && low < 0 ? 'vk-chart-base' : 'vk-chart-grid', x1: left, x2: left + plotW, y1: at, y2: at }, svg)
      el('text', { class: 'vk-chart-axis', x: left - 8, y: at + 4, 'text-anchor': 'end' }, svg).textContent = axisFormat(tick)
    }
    const count = Math.max(1, labels.length)
    const slot = type === 'bar' ? plotW / count : plotW / Math.max(1, count - 1)
    const xAt = (index) => (type === 'bar' ? left + slot * (index + 0.5) : left + (count === 1 ? plotW / 2 : slot * index))
    const every = Math.max(1, Math.ceil((Math.max(...labels.map((label) => label.length), 1) * 6.6 + 12) / (type === 'bar' ? slot : Math.max(slot, 1))))
    labels.forEach((label, index) => {
      if (index % every) return
      const text = el('text', { class: 'vk-chart-axis', x: xAt(index), y: height - 6, 'text-anchor': 'middle' }, svg)
      text.textContent = label
    })
    const band = el('rect', { class: 'vk-chart-band', x: 0, y: top, width: 0, height: plotH, visibility: 'hidden' }, svg)
    const guide = el('line', { class: 'vk-chart-guide', x1: 0, x2: 0, y1: top, y2: top + plotH, visibility: 'hidden' }, svg)
    const base = Math.round(y(Math.max(low, Math.min(0, high)))) + 0.5
    const marks = []
    if (type === 'bar') {
      const group = slot * 0.72
      const gap = series.length > 1 ? 2 : 0
      const barW = Math.max(1, (group - gap * (series.length - 1)) / Math.max(1, series.length))
      series.forEach((entry, s) => {
        entry.values.forEach((value, index) => {
          if (!Number.isFinite(value)) return
          const x = left + slot * index + (slot - group) / 2 + s * (barW + gap)
          const top = Math.min(y(value), base)
          const h = Math.max(1, Math.abs(y(value) - base))
          const bar = el('rect', { class: `vk-chart-bar vk-s${s + 1}`, x: x.toFixed(2), y: top.toFixed(2), width: barW.toFixed(2), height: h.toFixed(2), rx: Math.min(3, barW / 3) }, svg)
          marks.push(bar)
        })
      })
      el('line', { class: 'vk-chart-base', x1: left, x2: left + plotW, y1: base, y2: base }, svg)
    } else {
      el('line', { class: 'vk-chart-base', x1: left, x2: left + plotW, y1: top + plotH + 0.5, y2: top + plotH + 0.5 }, svg)
      series.forEach((entry, s) => {
        let d = ''
        let pen = false
        entry.values.forEach((value, index) => {
          if (!Number.isFinite(value)) return void (pen = false)
          d += `${pen ? 'L' : 'M'}${xAt(index).toFixed(2)} ${y(value).toFixed(2)}`
          pen = true
        })
        // The ground under a line that stands alone: nothing here, drawn from v4 on.
        if (series.length === 1 && d && !entry.values.some((value) => !Number.isFinite(value))) el('path', { class: 'vk-chart-area', fill: 'none', d: `${d}L${xAt(count - 1).toFixed(2)} ${top + plotH}L${xAt(0).toFixed(2)} ${top + plotH}Z` }, svg)
        el('path', { class: `vk-chart-line vk-s${s + 1}`, d }, svg)
      })
      series.forEach((entry, s) => {
        entry.values.forEach((value, index) => {
          if (!Number.isFinite(value)) return
          const point = el('circle', { class: `vk-chart-point vk-s${s + 1}`, cx: xAt(index).toFixed(2), cy: y(value).toFixed(2), r: count > 40 ? 0 : 3, 'data-index': index }, svg)
          marks.push(point)
        })
      })
    }
    geometry = { left, plotW, slot, xAt, band, guide, top, plotH }
    if (hover >= 0) show(hover)
  }

  function show(index) {
    hover = index
    const { slot, xAt, band, guide } = geometry
    if (type === 'bar') {
      band.setAttribute('x', (xAt(index) - slot / 2).toFixed(2))
      band.setAttribute('width', slot.toFixed(2))
      band.setAttribute('visibility', 'visible')
    } else {
      const x = Math.round(xAt(index)) + 0.5
      guide.setAttribute('x1', String(x))
      guide.setAttribute('x2', String(x))
      guide.setAttribute('visibility', 'visible')
      for (const point of svg.querySelectorAll('.vk-chart-point')) point.setAttribute('r', Number(point.getAttribute('data-index')) === index ? '4.5' : labels.length > 40 ? '0' : '3')
    }
    tip.replaceChildren()
    const title = document.createElement('div')
    title.className = 'vk-chart-tip-title'
    title.textContent = labels[index] ?? ''
    tip.append(title)
    series.forEach((entry, s) => {
      const row = document.createElement('div')
      row.className = `vk-chart-tip-row`
      const value = document.createElement('b')
      value.textContent = Number.isFinite(entry.values[index]) ? format(entry.values[index]) : '–'
      row.append(keyOf(entry, s), value)
      tip.append(row)
    })
    tip.hidden = false
    const scaleX = root.clientWidth / Math.max(200, Math.round(root.clientWidth))
    const x = xAt(index) * scaleX
    const tipW = tip.offsetWidth
    const place = x + 12 + tipW <= root.clientWidth ? x + 12 : Math.max(0, x - 12 - tipW)
    tip.style.left = `${place}px`
    tip.style.top = `${geometry.top}px`
  }

  function hide() {
    hover = -1
    tip.hidden = true
    geometry?.band.setAttribute('visibility', 'hidden')
    geometry?.guide.setAttribute('visibility', 'hidden')
    for (const point of svg.querySelectorAll('.vk-chart-point')) point.setAttribute('r', labels.length > 40 ? '0' : '3')
  }

  const point = (event) => {
    if (!geometry || !labels.length) return
    const box = svg.getBoundingClientRect()
    const x = ((event.clientX - box.left) / box.width) * Number(svg.viewBox.baseVal.width)
    const { left, plotW, slot } = geometry
    if (x < left - 4 || x > left + plotW + 4) return hide()
    const index = type === 'bar' ? Math.floor((x - left) / slot) : Math.round((x - left) / (labels.length === 1 ? 1 : slot))
    show(Math.max(0, Math.min(labels.length - 1, index)))
  }
  svg.addEventListener('pointermove', point)
  // A finger that taps does not move, and leaves as it lifts: its figure stays until the next tap.
  svg.addEventListener('pointerdown', point)
  svg.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') hide() })

  draw()
  let lastWidth = root.clientWidth
  const observer = new ResizeObserver(() => {
    if (root.clientWidth === lastWidth) return
    lastWidth = root.clientWidth
    draw()
  })
  observer.observe(root)
  return {
    update(next) {
      observer.disconnect()
      return chart(root, { ...spec, ...next })
    },
    destroy() {
      observer.disconnect()
      root.replaceChildren()
    },
  }
}

// ===== Briefing: where things stand and everything an agent asks, answered in place and sent once
// (docs/briefing.md). It draws the JSON of the `briefing` skill: stat tiles, callouts, sections of
// items (text, bullets, pictures and pairs, badges), a timeline, and on the items that ask: one
// choice that collapses to "Chose X" with Change, boxes to tick, words, and Skip. The answers bar
// follows the section that asks and counts them; one Send gives every answer to the agent as one
// turn. The draft is kept by the Workspace (this page has no storage), so a reload finds it again.
// The decision comes first: while he can answer here, the tiles follow the last section that asks;
// with nothing to answer (a report, one already sent, an earlier version) they lead, under the heading.

const briefings = new Set()

function h(tag, attributes = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === false || value === null) continue
    if (key === 'class') node.className = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child)
  return node
}

// Text with its inline marks (<b>, <i>, <code>), drawn as elements; everything else is text.
function marked(tag, text, attributes = {}) {
  return h(tag, attributes, marks(text).map((run) => {
    let node = document.createTextNode(run.text)
    if (run.code) node = h('code', {}, node)
    if (run.i) node = h('i', {}, node)
    if (run.b) node = h('b', {}, node)
    return node
  }))
}
const clock = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
}
const CALLOUT = { ok: 'ok', warn: 'warn', bad: 'bad', info: 'info', accent: 'info' }

// Pictures open in the kit's viewer (viewer.js): zoom into them, step through the item's set.
const showPicture = (pictures, index) => openViewer(pictures, index)

// How large the page's own pictures are, by their number (src/page-parts.ts): one that is still coming has its place.
const sizes = readJson(document.querySelector('meta[name="vk-sizes"]')?.content)

// A picture with its caption; a tall one (a phone's) is drawn narrow.
const TALL = 1.25, TALLEST = 480
function shot(picture, all, index) {
  const [width, height] = sizes?.[/^\/w\/.*\/(\d+)\?/.exec(picture.src)?.[1]] ?? []
  const tall = height > width * TALL
  const img = h('img', { src: picture.src, alt: picture.caption ?? '', loading: 'lazy', width, height, style: tall ? `width:${Math.min(width, TALLEST * width / height)}px` : undefined })
  const figure = h('figure', { class: 'vk-brief-shot', style: picture.width ? `max-width:${picture.width}px` : undefined },
    h('button', { type: 'button', class: 'vk-brief-shot-open', 'aria-label': `Enlarge ${picture.caption ?? `picture ${index + 1}`}`, onclick: () => showPicture(all, index) }, img),
    picture.caption ? h('figcaption', {}, picture.caption) : null)
  figure.classList.toggle('vk-brief-portrait', tall)
  // A photo that says it lies on its side is the other way round than its size.
  const measure = () => {
    const stands = img.naturalHeight > img.naturalWidth * TALL
    if (stands !== tall) img.removeAttribute('style')
    figure.classList.toggle('vk-brief-portrait', stands)
  }
  if (img.complete && img.naturalWidth) measure()
  else img.addEventListener('load', measure, { once: true })
  return figure
}

/**
 * Draws a Briefing into `target` from its JSON (the `briefing` skill's spec, the same JSON a
 * Workspace publish of kind `briefing` takes). Returns `{ picks(), destroy() }`, or null with the
 * reason shown.
 */
function briefing(target, spec) {
  const root = typeof target === 'string' ? document.querySelector(target) : target
  if (!root) return null
  const checked = checkBriefing(spec)
  if ('invalid' in checked) {
    root.replaceChildren(h('div', { class: 'vk-callout vk-callout-bad' }, h('strong', { class: 'vk-callout-title' }, 'This Briefing cannot be shown'), checked.invalid))
    console.error('vk:', checked.invalid)
    return null
  }
  const b = checked.briefing
  const asking = askItems(b)
  // picks: the draft. editing: answered choices reopened with Change. sent: what went from this
  // page, by version. busy: a send is out.
  let picks = {}
  let sent = null
  let busy = false
  let status = ''
  const editing = new Set()
  const version = () => (typeof context.workspace?.v === 'number' ? context.workspace.v : null)
  const sentHere = () => Boolean(sent && version() !== null && sent.v === version())
  const locked = () => sentHere() || older() || busy
  // A field can receive input before the first state reply. Keep the
  // changed fields, including clears, but wait for the rest before saving.
  let restoring = Boolean(host)
  const changed = new Map()
  let saveTimer = 0
  const save = (id, change) => {
    if (restoring) {
      const fields = changed.get(id) ?? new Set()
      // Skip and Unskip replace the entire answer.
      for (const key of change ? Object.keys(change) : ['skip']) fields.add(key)
      changed.set(id, fields)
      return
    }
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void connect().then(() => request('vocorum/briefing/draft', { id: b.id, picks })), 250)
  }
  // `from`: the control he tapped to answer, kept clear of the answers bar once the page is redrawn
  // (not given while he writes: the page is not moved under the keyboard).
  const update = (id, change, from) => {
    if (locked()) return
    const was = picks[id] && !('skip' in picks[id]) ? picks[id] : {}
    const next = { ...was, ...change }
    for (const key of Object.keys(next)) if (next[key] === undefined || (Array.isArray(next[key]) && !next[key].length) || next[key] === '') delete next[key]
    if (answered(next)) picks[id] = next
    else delete picks[id]
    save(id, change)
    redraw()
    reveal(from)
  }

  const views = new Map()
  function card(item) {
    const isAsk = asks(item)
    const all = [...item.pairs.flat(), ...item.pictures]
    let n = 0
    const pictures = all.length
      ? h('div', { class: 'vk-brief-pictures' },
          item.pairs.map((pair) => h('div', { class: 'vk-brief-pair' }, pair.map((p) => shot(p, all, n++)))),
          item.pictures.map((p) => shot(p, all, n++)))
      : null
    const head = h('div', { class: 'vk-card-head' }, h('h3', { class: 'vk-card-title' }, item.title), item.badge ? h('span', { class: `vk-badge vk-badge-${item.tone ?? 'accent'}` }, item.badge) : null)
    const body = [
      ...item.text.map((p) => marked('p', p)),
      item.bullets.length ? h('ul', {}, item.bullets.map((x) => marked('li', x))) : null,
    ]
    if (!isAsk) return h('section', { class: 'vk-card vk-brief-item', 'data-item': item.id }, head, h('div', { class: 'vk-brief-body' }, body, pictures))

    const chose = h('b')
    const change = h('button', { type: 'button', class: 'vk-btn vk-btn-ghost vk-brief-change', onclick: () => {
      if (locked()) return
      editing.add(item.id)
      redraw()
      choices[0]?.focus({ preventScroll: true })
      reveal(group)
    } }, 'Change')
    const chosen = h('div', { class: 'vk-brief-chosen', role: 'status' }, h('span', { class: 'vk-brief-tick', 'aria-hidden': 'true' }, '✓'), h('span', {}, 'Chose ', chose), change)
    const choices = item.choices.map((c) => h('button', { type: 'button', class: `vk-btn ${c.primary ? 'vk-btn-go' : 'vk-btn-secondary'} vk-brief-choice`, 'data-choice': c.label, onclick: () => {
      editing.delete(item.id)
      update(item.id, { choice: c.label }, chosen)
    } }, h('span', {}, c.label)))
    const group = h('div', { class: 'vk-row vk-brief-choices', role: 'group', 'aria-label': item.title }, choices)
    const boxes = item.multi.map((label) => h('input', { type: 'checkbox', value: label, onchange: (event) => update(item.id, { ticked: boxes.filter((x) => x.checked).map((x) => x.value) }, event.target.closest('label')) }))
    const note = item.free ? h('textarea', { class: 'vk-textarea vk-brief-free', rows: 2, placeholder: item.free_hint ?? 'Anything to add?', 'aria-label': `${item.title}: ${item.free_hint ?? 'Anything to add?'}`, oninput: () => update(item.id, { text: note.value.trim() || undefined }) }) : null
    const skip = h('button', { type: 'button', class: 'vk-btn vk-btn-ghost vk-brief-skip', onclick: () => {
      if (locked()) return
      editing.delete(item.id)
      if (picks[item.id] && 'skip' in picks[item.id]) delete picks[item.id]
      else picks[item.id] = { skip: true }
      save(item.id)
      redraw()
      reveal(skip)
    } }, 'Skip')
    // Its badge and Skip go to the next row together, where the question leaves them no room.
    head.append(h('span', { class: 'vk-brief-side' }, [...head.children].slice(1), h('span', { class: 'vk-spacer' }), skip))
    const node = h('section', { class: 'vk-card vk-brief-item', 'data-item': item.id, 'data-asks': '', id: `vk-brief-${b.id}-${item.id}` }, head,
      h('div', { class: 'vk-brief-body' }, body,
        h('div', { class: 'vk-brief-ask' },
          choices.length ? group : null,
          choices.length ? chosen : null,
          boxes.length ? h('div', { class: 'vk-brief-checks' }, item.multi.map((label, i) => h('label', { class: 'vk-check' }, boxes[i], ` ${label}`))) : null,
          note),
        h('div', { class: 'vk-brief-skipped', role: 'status' }, 'Skipped. It goes to the agent as skipped.'),
        pictures))
    views.set(item.id, { item, node, choices, boxes, note, chose, change, skip })
    return node
  }

  const count = h('span', { class: 'vk-badge vk-badge-accent vk-tabular vk-brief-count' })
  // Titles in Needs you carry their own numbers: the list adds none.
  const summary = h('ul', { class: 'vk-brief-summary' })
  const sendButton = h('button', { type: 'button', class: 'vk-btn vk-btn-go vk-btn-lg vk-brief-send', onclick: () => void submit() }, b.send ?? 'Send all answers')
  const newest = h('button', { type: 'button', class: 'vk-btn vk-btn-secondary vk-btn-lg vk-brief-newest', onclick: () => void openNewest() }, 'Open the newest')
  const hint = h('span', { class: 'vk-small vk-muted vk-brief-hint' })
  const said = h('div', { class: 'vk-small vk-brief-status', role: 'status', 'aria-live': 'polite' })
  const review = h('button', { type: 'button', class: 'vk-btn vk-btn-ghost vk-brief-review', 'aria-expanded': 'false', onclick: () => {
    const open = bar.dataset.open !== 'true'
    bar.dataset.open = String(open)
    review.setAttribute('aria-expanded', String(open))
    review.textContent = open ? 'Hide' : 'Review'
  } }, 'Review')
  const bar = h('div', { class: 'vk-card vk-footbar vk-brief-bar', 'data-open': 'false' },
    h('div', { class: 'vk-card-head' }, h('h3', { class: 'vk-card-title' }, 'Your answers'), count, h('span', { class: 'vk-spacer' }), review),
    summary,
    h('div', { class: 'vk-brief-bar-foot' }, sendButton, newest, hint),
    said)

  const at = barSection(b)
  const hero = h('header', { class: 'vk-brief-hero' }, h('h1', {}, b.title), b.subtitle ? h('p', { class: 'vk-muted' }, b.subtitle) : null)
  const tiles = b.stats.length
    ? h('div', { class: `vk-grid-${Math.min(4, b.stats.length)} vk-brief-stats` }, b.stats.map((s) => h('div', { class: 'vk-card vk-stat' }, h('div', { class: 'vk-stat-value' }, s.value), h('div', { class: 'vk-stat-label' }, s.label), s.note ? h('div', { class: 'vk-stat-note' }, s.note) : null)))
    : null
  // Each section's last node: what the tiles follow when it is the last that asks.
  const ends = []
  const page = h('div', { class: 'vk-brief', 'data-briefing': b.id },
    hero,
    b.callouts.map((c) => h('div', { class: `vk-callout vk-callout-${CALLOUT[c.tone]}` }, h('div', { class: 'vk-callout-title' }, c.title), marked('div', c.text))),
    b.sections.map((s, i) => {
      const grid = h('div', { class: 'vk-brief-grid' }, s.items.map(card))
      ends.push(i === at ? bar : grid)
      return [h('h2', { class: 'vk-brief-sec' }, s.title, s.hint ? h('small', {}, s.hint) : null), grid, i === at ? bar : null]
    }),
    b.timeline.length
      ? [h('h2', { class: 'vk-brief-sec' }, 'What happens next, by itself'), h('section', { class: 'vk-card' }, h('table', { class: 'vk-table vk-table-compact' }, h('tbody', {}, b.timeline.map((t) => h('tr', {}, h('td', { class: 'vk-tabular' }, t.when), h('td', {}, t.what))))))]
      : null)
  root.replaceChildren(page)

  // Where the tiles go. He opens a Briefing to decide, so while he can answer here they follow
  // the last section that asks; a Briefing with nothing to answer here is a report and they lead.
  // Decided as the page opens, never at a Send: nothing moves under what he is reading.
  const lastAsk = b.sections.reduce((last, s, i) => (s.items.some(asks) ? i : last), -1)
  function arrange() {
    if (!tiles) return
    const before = lastAsk >= 0 && !sentHere() && !older() ? ends[lastAsk] : hero
    if (tiles.previousElementSibling !== before) before.after(tiles)
  }

  // The answers bar stays at the foot of the view while its section is on screen, so it lies over
  // the page there. Its height is kept in --vk-brief-bar, and kit.css keeps that much under
  // whatever the page scrolls to in the part the bar can cover (a focused control, a link); what
  // he just answered with is moved clear of the bar by the same rule.
  const clearance = () => {
    const height = bar.isConnected ? Math.ceil(bar.getBoundingClientRect().height) : 0
    if (height) page.style.setProperty('--vk-brief-bar', `${height}px`)
    else page.style.removeProperty('--vk-brief-bar')
  }
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(clearance) : null
  function reveal(node) {
    if (!node?.isConnected) return
    clearance()
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function redraw(restored = false) {
    const here = sentHere()
    const off = locked()
    const shown = here ? sent.picks : picks
    const previous = sent && !here ? sent.picks : null
    for (const { item, node, choices, boxes, note, chose, change, skip } of views.values()) {
      const p = shown[item.id]
      const state = !answered(p) ? 'open' : 'skip' in p ? 'skipped' : 'answered'
      const choice = p && !('skip' in p) ? p.choice : undefined
      node.dataset.state = state
      // A choice collapses to the Line until Change; boxes and words stay as they are.
      node.dataset.chosen = String(Boolean(choice) && !(editing.has(item.id) && !off))
      node.dataset.changed = String(Boolean(previous && JSON.stringify(previous[item.id] ?? null) !== JSON.stringify(p ?? null)))
      node.dataset.tone = item.choices.find((c) => c.label === choice)?.primary ? 'primary' : 'secondary'
      for (const button of choices) {
        button.setAttribute('aria-pressed', String(button.dataset.choice === choice))
        button.disabled = off
      }
      chose.textContent = choice ?? ''
      change.hidden = off
      const ticked = p && !('skip' in p) ? p.ticked ?? [] : []
      for (const box of boxes) {
        box.checked = ticked.includes(box.value)
        box.disabled = off
      }
      if (note) {
        note.disabled = off
        const text = p && !('skip' in p) ? p.text ?? '' : ''
        if ((restored || document.activeElement !== note) && note.value.trim() !== text) note.value = text
      }
      skip.disabled = off
      skip.textContent = state === 'skipped' ? 'Unskip' : 'Skip'
      skip.setAttribute('aria-pressed', String(state === 'skipped'))
    }
    const { answered: n, skipped, open } = tally(b, shown)
    count.textContent = `${n} of ${asking.length} answered`
    summary.replaceChildren(...answersOf(b, shown).flatMap((a) => a.state === 'open' ? [] : [h('li', {}, h('a', { href: `#vk-brief-${b.id}-${a.id}`, onclick: (event) => {
      event.preventDefault()
      document.getElementById(`vk-brief-${b.id}-${a.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    } }, a.title), `: ${a.state === 'skipped' ? 'skipped' : a.answer}`)]))
    summary.hidden = !summary.childElementCount
    const isOlder = older()
    sendButton.disabled = restoring || off || n + skipped === 0
    sendButton.textContent = busy ? 'Sending…' : here ? 'Sent' : sent ? 'Send again' : b.send ?? 'Send all answers'
    newest.hidden = !isOlder
    // At rest (nothing answered, nothing sent) a narrow bar leaves the hint out: it says nothing he must act on yet.
    bar.dataset.rest = String(!isOlder && !sent && n + skipped === 0)
    hint.textContent = isOlder
      ? `${OLDER}.`
      : here
        ? `Sent at ${clock(sent.at)}. A newer version can change an answer.`
        : sent
          ? `Last sent at ${clock(sent.at)}. Change any answer and send again.`
          : open
            ? `${open} left open: they go as open. Skipped items go as skipped.`
            : 'Everything has an answer or a skip.'
    said.textContent = status
    page.dataset.state = here ? 'sent' : isOlder ? 'older' : 'open'
  }

  async function submit() {
    if (restoring || locked()) return
    busy = true
    status = ''
    redraw()
    clearTimeout(saveTimer)
    await connect()
    const reply = await request('vocorum/briefing/send', { id: b.id, briefing: spec, picks }, 30000)
    busy = false
    if (reply.ok) {
      sent = reply.result.sent
      picks = { ...sent.picks }
      editing.clear()
      status = 'Sent. Your answers went to the agent.'
    } else status = reply.error === 'No Workspace is listening.' ? 'Open this page in Vocorum to send your answers.' : reply.error
    redraw()
  }

  const self = { redraw }
  arrange()
  if (asking.length) {
    briefings.add(self)
    redraw()
    watch?.observe(bar)
    clearance()
    // What he had picked before a reload, and what was already sent from this page.
    void connect().then(() => request('vocorum/briefing/state', { id: b.id })).then((reply) => {
      if (reply.ok) {
        restoring = false
        sent = reply.result.sent ?? null
        const loaded = carryPicks(b, reply.result.draft ?? (sent ? sent.picks : {}))
        if (!locked() && changed.size) {
          for (const [id, fields] of changed) {
            const previous = loaded[id]
            if (previous && !('skip' in previous) && !fields.has('skip')) {
              for (const key of fields) delete previous[key]
            } else delete loaded[id]
            const next = { ...loaded[id], ...picks[id] }
            if (answered(next)) loaded[id] = next
            else delete loaded[id]
          }
        }
        picks = loaded
        if (!locked() && changed.size) save()
        changed.clear()
        redraw(true)
      } else if (host) {
        status = reply.error
        redraw()
      }
      // Now it is known whether this version was sent already, or is an earlier one.
      arrange()
    })
  }
  return {
    picks: () => ({ ...picks }),
    destroy() {
      briefings.delete(self)
      watch?.disconnect()
      root.replaceChildren()
    },
  }
}

// ===== Declarative wiring: plain HTML that works without writing script.

function readJson(text) {
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    console.error('vk: not JSON:', text)
    return {}
  }
}

function formData(form) {
  const data = {}
  for (const [key, value] of new FormData(form)) {
    if (typeof value !== 'string') continue
    if (key in data) data[key] = [].concat(data[key], value)
    else data[key] = value
  }
  return data
}

async function run(element, job) {
  element.setAttribute('aria-busy', 'true')
  const reply = await job
  element.removeAttribute('aria-busy')
  element.dataset.vkState = reply.ok ? 'sent' : 'failed'
  element.dispatchEvent(new CustomEvent('vk:result', { detail: reply, bubbles: true, cancelable: true }))
  return reply
}

// A held Enter or Space presses a control once (the app's own rule; a page is in a frame of its own,
// where the app does not hear its keys). A repeated key on a button or a link does nothing: a button
// that sends would otherwise send again each time its reply came back. Space never presses a link (on
// one it scrolls the page), so held there it goes on scrolling. In a field typing goes on (new lines,
// spaces), but a held Enter in a field of one line sends no form again. A control meant to step while
// the key is held says so with data-vk-key-repeat, on itself or on its group.
const FIELD = 'input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio]), select, textarea, [contenteditable]:not([contenteditable="false"])'
const CONTROL = 'button, a[href], area[href], summary, input[type=button], input[type=submit], input[type=reset], [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=tab]'
window.addEventListener('keydown', (event) => {
  if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ') || !(event.target instanceof Element)) return
  const field = event.target.closest(FIELD)
  if (field) {
    if (event.key === 'Enter' && field.form && !field.matches('textarea, [contenteditable]')) event.preventDefault()
    return
  }
  const control = event.target.closest(CONTROL)
  if (!control || event.target.closest('[data-vk-key-repeat]') || (event.key === ' ' && control.matches('a[href], area[href], [role=link]'))) return
  event.preventDefault()
  event.stopPropagation()
}, true)

// The wired forms with a send away: one at a time, as a button's (aria-busy).
const sending = new WeakSet()

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-vk-action], [data-vk-message]') : null
  if (!target || target instanceof HTMLFormElement || target.getAttribute('aria-busy') === 'true') return
  // A submit button of a wired form is sent by the form's submit, with the form's fields.
  if (target instanceof HTMLButtonElement && target.type === 'submit' && target.form?.matches('[data-vk-action]')) return
  if (target.matches('[data-vk-action]')) void run(target, send(target.dataset.vkAction, readJson(target.dataset.vkData)))
  else void run(target, message(target.dataset.vkMessage))
})

document.addEventListener('submit', (event) => {
  const form = event.target
  if (!(form instanceof HTMLFormElement) || !form.matches('[data-vk-action]')) return
  event.preventDefault()
  if (sending.has(form)) return
  const submitter = event.submitter
  const name = submitter?.dataset.vkAction ?? form.dataset.vkAction
  const data = { ...formData(form), ...readJson(submitter?.dataset.vkData) }
  sending.add(form)
  void run(submitter ?? form, send(name, data)).finally(() => sending.delete(form))
})

// A table nobody wrapped is as wide as its words, and on a narrow page the whole page then slid sideways with it. Such a
// table scrolls in its own place; one that fits is left as it is.
let fitting = false
function fitTables() {
  fitting = false
  const edge = document.documentElement.clientWidth + 1
  for (const table of document.querySelectorAll('.vk table')) {
    if (table.parentElement.closest('table')) continue
    const left = table.scrollLeft
    table.classList.remove('vk-table-scrolls')
    // Where words go from right to left, what is too wide goes out on the left.
    const { left: from, right } = table.getBoundingClientRect(), room = table.parentElement.getBoundingClientRect()
    if (right <= edge && right <= room.right + 1 && from >= -1 && from >= room.left - 1) continue
    let held = table.parentElement
    while (held !== document.body && getComputedStyle(held).overflowX === 'visible') held = held.parentElement
    if (held !== document.body) continue
    table.classList.add('vk-table-scrolls')
    table.scrollLeft = left
  }
}
if (typeof ResizeObserver === 'function') {
  const fit = new ResizeObserver(() => {
    if (fitting) return
    fitting = true
    requestAnimationFrame(fitTables)
  })
  const watchBody = () => fit.observe(document.body)
  if (document.body) watchBody()
  else document.addEventListener('DOMContentLoaded', watchBody)
}

/** Wires up sortable tables, data-vk-chart elements and Briefings under `root` (done once on load). */
function init(root = document) {
  // Pictures open in the viewer and zoom into their own pixels (viewer.js).
  bindPictures(root)
  for (const table of root.querySelectorAll('table.vk-sortable')) sortable(table)
  for (const node of root.querySelectorAll('[data-vk-chart]:not([data-vk-drawn])')) {
    const source = node.querySelector('script[type="application/json"]')
    const spec = readJson(source ? source.textContent : node.getAttribute('data-vk-chart'))
    node.setAttribute('data-vk-drawn', '')
    chart(node, spec)
  }
  // A Briefing: its JSON in the element itself (a script of type application/json).
  for (const node of root.querySelectorAll('script[data-vk-briefing]:not([data-vk-drawn])')) {
    node.setAttribute('data-vk-drawn', '')
    const place = document.createElement('div')
    node.after(place)
    briefing(place, readJson(node.textContent))
  }
  lockOlder(root)
}

/** What he filled in and did not send, kept on his device by the Workspace under an id of the page's (v4's forms). */
const kept = {
  read: (id) => connect().then(() => request('vocorum/briefing/state', { id })).then((reply) => (reply.ok ? reply.result.draft : null)),
  keep: (id, picks) => connect().then(() => request('vocorum/briefing/draft', { id, picks })),
}

export const vk = { version: 3, kept, viewer: openViewer, send, message, openLink, openNewest, onContext, connect, chart, sortable, sortTable, briefing, init, get context() { return context } }
window.vk = vk

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init())
else init()
void connect()

export default vk

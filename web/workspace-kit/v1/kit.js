// Vocorum Workspace kit v1: sortable tables, small SVG charts and the bridge to the Workspace.
// No dependencies and no network. Import it as a module:
//   <script type="module">import { vk } from '/kit/v1/kit.js'</script>
// or load it with <script type="module" src="/kit/v1/kit.js"> and use window.vk.

const SVG = 'http://www.w3.org/2000/svg'
const PROTOCOL = '2026-01-26'
const ACTION_LIMIT = 2048
const REPLY_WAIT = 15000
const INIT_WAIT = 3000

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
  // The app has dark and OG only; any other theme the host names (light included) draws dark.
  if (typeof theme === 'string') document.documentElement.dataset.theme = theme === 'og' ? 'og' : 'dark'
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
        appInfo: { name: document.title || 'Workspace page', version: 'vocorum-kit-v1' },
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
    series.forEach((entry, index) => {
      const key = document.createElement('span')
      key.className = `vk-chart-key vk-s${index + 1}`
      const name = document.createElement('span')
      name.textContent = entry.name
      key.append(name)
      legend.append(key)
    })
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
      const key = document.createElement('span')
      key.className = `vk-chart-key vk-s${s + 1}`
      const name = document.createElement('span')
      name.textContent = entry.name
      key.append(name)
      const value = document.createElement('b')
      value.textContent = Number.isFinite(entry.values[index]) ? format(entry.values[index]) : '–'
      row.append(key, value)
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

  svg.addEventListener('pointermove', (event) => {
    if (!geometry || !labels.length) return
    const box = svg.getBoundingClientRect()
    const x = ((event.clientX - box.left) / box.width) * Number(svg.viewBox.baseVal.width)
    const { left, plotW, slot } = geometry
    if (x < left - 4 || x > left + plotW + 4) return hide()
    const index = type === 'bar' ? Math.floor((x - left) / slot) : Math.round((x - left) / (labels.length === 1 ? 1 : slot))
    show(Math.max(0, Math.min(labels.length - 1, index)))
  })
  svg.addEventListener('pointerleave', hide)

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
  element.dispatchEvent(new CustomEvent('vk:result', { detail: reply, bubbles: true }))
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
    const { right } = table.getBoundingClientRect()
    if (right <= edge && right <= table.parentElement.getBoundingClientRect().right + 1) continue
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

/** Wires up sortable tables and data-vk-chart elements under `root` (done once on load). */
function init(root = document) {
  for (const table of root.querySelectorAll('table.vk-sortable')) sortable(table)
  for (const node of root.querySelectorAll('[data-vk-chart]:not([data-vk-drawn])')) {
    const source = node.querySelector('script[type="application/json"]')
    const spec = readJson(source ? source.textContent : node.getAttribute('data-vk-chart'))
    node.setAttribute('data-vk-drawn', '')
    chart(node, spec)
  }
}

export const vk = { version: 1, send, message, openLink, onContext, connect, chart, sortable, sortTable, init, get context() { return context } }
window.vk = vk

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init())
else init()
void connect()

export default vk

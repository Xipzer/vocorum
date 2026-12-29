// Vocorum Workspace kit v4: v3's script (charts, tables, the viewer, the bridge), and what plain HTML needs beside its
// stylesheet: what a column holds, a choice that fits on one line, what became of a press, and a form that is still
// filled in when he comes back.
//   <link rel="stylesheet" href="/kit/v4/kit.css"><script type="module" src="/kit/v4/kit.js"></script><body class="vk">

import { vk as v3 } from '../v3/kit.js?parts'

const { body } = document
body.classList.add('vk')

// ===== What a column holds
const NUMBER = /^[+\-−~<>≈]?\s*\p{Sc}?\s*[+\-−]?\d[\d.,'’  ]*(?:\s*(?:\p{Sc}|[%°²³/]|\p{L})+){0,2}$/u
const inCompare = (table) => table.closest('.vk-compare')

function columns(table) {
  const head = [...(table.tHead?.rows[0]?.cells ?? [])], rows = [...table.tBodies].flatMap((part) => [...part.rows])
  // Cells that span tell nothing of a column.
  if (!rows.length || [...table.rows].some((row) => [...row.cells].some((cell) => cell.colSpan > 1 || cell.rowSpan > 1))) return
  for (let at = 1; at < Math.max(...rows.map((row) => row.cells.length)); at++) {
    const cells = rows.map((row) => row.cells[at]).filter(Boolean), said = cells.map((cell) => cell.innerText.trim()).filter(Boolean)
    if (!said.length || cells.some((cell) => cell.querySelector('input, select, textarea, img, svg, progress, meter'))) continue
    const longest = Math.max(...said.map((words) => words.length))
    const kind = said.every((words) => NUMBER.test(words) && longest < 18) ? 'vk-is-num' : longest > 32 ? 'vk-is-long' : longest < 15 ? 'vk-is-short' : ''
    for (const cell of [head[at], ...cells, table.tFoot?.rows[0]?.cells[at]]) {
      cell?.classList.remove('vk-is-num', 'vk-is-long', 'vk-is-short')
      if (kind && cell && (cell !== head[at] || kind === 'vk-is-num')) cell.classList.add(kind)
    }
    const name = head[at]?.innerText.trim()
    if (name && kind !== 'vk-is-long') for (const cell of cells) cell.dataset.vkColumn = name
  }
}

function place(table) {
  table.classList.remove('vk-table-rows')
  if (!table.querySelector('.vk-is-long') || table.matches('.vk-sortable') || !table.tHead || innerWidth > 599) return
  const wrap = table.parentElement
  const slides = table.classList.contains('vk-table-scrolls')
  if (!slides && table.getBoundingClientRect().width <= wrap.clientWidth + 1) return
  table.classList.remove('vk-table-scrolls')
  table.classList.add('vk-table-rows')
}

// ===== One of a few: on one line where the words fit on it
function oneOf(set) {
  const labels = [...set.children].filter((one) => one.matches('label')), radios = set.querySelectorAll('input[type=radio]')
  if (labels.length < 2 || labels.length > 6 || radios.length !== labels.length || labels.some((one) => one.innerText.trim().length > 24 || !one.querySelector(':scope > input[type=radio]'))) return
  set.classList.add('vk-one-of')
  if (new Set(labels.map((one) => Math.round(one.getBoundingClientRect().top))).size > 1) set.classList.remove('vk-one-of')
}

let due = false, lately = new WeakSet()
function dress() {
  due = false
  for (const table of document.querySelectorAll('.vk table')) {
    if (inCompare(table)) continue
    if (!lately.has(table)) { lately.add(table); columns(table) }
    place(table)
  }
  for (const set of document.querySelectorAll('.vk fieldset')) oneOf(set)
  forms()
}
// After v3 has fitted the tables, which it does in the same frame.
const soon = () => { if (!due) { due = true; requestAnimationFrame(() => requestAnimationFrame(dress)) } }
new ResizeObserver(soon).observe(body)
new MutationObserver((list) => {
  for (const { target } of list) { const table = (target.nodeType === 1 ? target : target.parentElement)?.closest('table'); if (table) lately.delete(table) }
  soon()
}).observe(body, { childList: true, characterData: true, subtree: true })

// ===== What became of a press. A page that says it itself calls preventDefault() on vk:result.
const lines = new WeakMap()
function lineOf(control) {
  const form = control.closest('form'), owner = form ?? control
  let line = lines.get(owner)
  if (!line?.isConnected) {
    line = document.createElement('small')
    line.className = 'vk-said'
    line.setAttribute('role', 'status')
    if (form) form.append(line)
    else control.after(line)
    lines.set(owner, line)
  }
  return line
}
window.addEventListener('vk:result', (event) => {
  const control = event.target, { ok, error } = event.detail
  if (event.defaultPrevented || !(control instanceof Element) || control.matches('[data-vk-message]')) return
  const line = lineOf(control), again = line.dataset.state === 'sent'
  line.dataset.state = ok ? 'sent' : 'failed'
  line.textContent = ok ? (again ? 'Sent again.' : 'Sent.') : error || 'Not sent.'
  const form = control.closest('form')
  if (!ok || !form) return
  // For one after the other: empty again, and kept as such.
  if (form.matches('[data-vk-clear]')) form.reset()
  kept.get(form)?.gone()
})

// ===== A form that is still filled in: what he typed is kept on his device, as a Briefing's answers are, until it is sent.
const kept = new Map()
// A password stays one when its page shows it, as a field of plain text.
const secret = new WeakSet()
const SECRET = '[type=password], [autocomplete*="password" i], [autocomplete="one-time-code" i], [autocomplete*="cc-" i]'
const guard = (form) => { for (const one of form.elements) if (one.matches(SECRET)) secret.add(one) }
const fields = (form) => [...form.elements].filter((one) => one.name && !one.disabled && !secret.has(one) && !one.matches('button, fieldset, output, [type=hidden], [type=file], [type=submit], [type=reset], [type=button], [type=image]'))
const isMark = (one) => one.matches('[type=checkbox], [type=radio]')
const asMade = (one) => (isMark(one) ? one.checked === one.defaultChecked : one.matches('select') ? [...one.options].every((o) => o.selected === o.defaultSelected) || (!one.querySelector('[selected]') && one.selectedIndex === 0) : one.value === one.defaultValue)

function filled(form) {
  const out = {}
  if (fields(form).every(asMade)) return out
  for (const one of fields(form)) {
    if (isMark(one)) { out[one.name] ??= { ticked: [] }; if (one.checked) out[one.name].ticked.push(one.value) }
    else out[one.name] ??= { text: one.value }
  }
  return out
}

function keepForm(form, id) {
  let timer
  guard(form)
  // A field that comes later, and one that becomes a password or stops being one.
  new MutationObserver(() => guard(form)).observe(form, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'autocomplete'] })
  const save = (what) => { clearTimeout(timer); timer = setTimeout(() => void v3.kept.keep(id, what ?? filled(form)), what ? 0 : 200) }
  form.addEventListener('input', () => { guard(form); save() })
  form.addEventListener('reset', () => save({}))
  kept.set(form, { gone: () => save({}) })
  void v3.kept.read(id).then((held) => {
    if (!held || !fields(form).every(asMade)) return
    const changed = fields(form).filter((one) => {
      const was = held[one.name]
      if (!was) return false
      const before = isMark(one) ? one.checked : one.value
      if (isMark(one)) one.checked = Boolean(was.ticked?.includes(one.value))
      else if (typeof was.text === 'string') one.value = was.text
      return before !== (isMark(one) ? one.checked : one.value)
    })
    for (const one of changed) for (const name of ['input', 'change']) one.dispatchEvent(new Event(name, { bubbles: true }))
  })
}

const taken = new Set()
function forms() {
  for (const form of document.querySelectorAll('form[data-vk-action]')) {
    if (kept.has(form)) continue
    lineOf(form)
    const name = `form-${form.id || form.dataset.vkAction}`.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 30)
    let id = name
    for (let n = 2; taken.has(id); n++) id = `${name.slice(0, 29)}${n}`
    taken.add(id)
    // A device can still hold the v3 script from before it knew of this.
    if (v3.kept) keepForm(form, id)
    else kept.set(form, { gone() {} })
  }
}

dress()

export const vk = v3
export default vk

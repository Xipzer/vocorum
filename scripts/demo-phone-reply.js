// Phone GIF for the README: swipe a message right to left to reply, write the reply, send it.
// Runs in the iOS app: max/scripts/native-shots-ios.sh --set theme=dark,timeFormat=24 --journey scripts/demo-phone-reply.js --film 12
// (an async function body with places defined). The film is cut to a GIF from about 3 s in.
// The finger is drawn into the page: a Simulator recording has none.
(() => {
  if (window.__gifPointer) return
  window.__gifPointer = true
  const css = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483647;will-change:transform;'
  const add = () => {
    const arrow = document.createElement('div')
    arrow.style.cssText = css + 'width:22px;height:22px;display:none'
    arrow.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 17 L7.2 13.2 L10 19.5 L12.6 18.4 L9.9 12.2 L15.5 12.2 Z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
    const finger = document.createElement('div')
    finger.style.cssText = css + 'width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgb(255 255 255 / 0.35);border:2px solid rgb(255 255 255 / 0.8);display:none'
    document.documentElement.append(arrow, finger)
    const ring = (x, y) => {
      const r = document.createElement('div')
      r.style.cssText = css + 'width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;border:3px solid rgb(255 255 255 / 0.9);transform:translate(' + x + 'px,' + y + 'px) scale(0.3);opacity:1;transition:transform 380ms ease-out,opacity 380ms ease-out'
      document.documentElement.append(r)
      requestAnimationFrame(() => requestAnimationFrame(() => { r.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(1.3)'; r.style.opacity = '0' }))
      setTimeout(() => r.remove(), 450)
    }
    addEventListener('mousemove', (e) => { arrow.style.display = 'block'; arrow.style.transform = 'translate(' + (e.clientX - 3) + 'px,' + (e.clientY - 2) + 'px)' }, true)
    addEventListener('mousedown', (e) => ring(e.clientX, e.clientY), true)
    const touch = (e) => {
      const t = e.touches[0]
      if (!t) { finger.style.display = 'none'; return }
      arrow.style.display = 'none'
      finger.style.display = 'block'
      finger.style.transform = 'translate(' + t.clientX + 'px,' + t.clientY + 'px)'
    }
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) addEventListener(type, touch, true)
  }
  if (document.documentElement) add(); else addEventListener('DOMContentLoaded', add)
})()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (test, ms = 15000) => { for (let t = 0; t < ms && !test(); t += 100) await sleep(100); if (!test()) throw new Error('never showed') }
location.hash = places.thread
await until(() => [...document.querySelectorAll('.message[data-reply]')].some((r) => r.textContent.includes('Pushed, and added')))
await sleep(1500)
const row = [...document.querySelectorAll('.message[data-reply]')].find((r) => r.textContent.includes('Pushed, and added'))
const box = row.getBoundingClientRect()
const y = box.top + Math.min(box.height / 2, 40)
const touch = (x) => new Touch({ identifier: 1, target: row, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, screenX: x, screenY: y, radiusX: 12, radiusY: 12, force: 1 })
const fire = (type, x) => {
  const t = touch(x)
  const held = type === 'touchend' ? [] : [t]
  row.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: held, targetTouches: held, changedTouches: [t] }))
}
// A finger drawn across the row, right to left, past the catch point, then lifted.
const from = box.right - 40
fire('touchstart', from)
for (let i = 1; i <= 16; i++) { await sleep(24); fire('touchmove', from - i * 8) }
await sleep(220)
fire('touchend', from - 128)
await until(() => document.querySelector('.footer-line')?.textContent.includes('Replying to'))
await sleep(900)
// The reply, written a few letters at a time as a person types, then sent.
const field = document.querySelector('textarea[aria-label^="Message"]')
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
const words = 'Thanks! Tag it as 1.4 too'
for (let n = 2; n <= words.length; n += 2) { set.call(field, words.slice(0, n)); field.dispatchEvent(new Event('input', { bubbles: true })); await sleep(90) }
set.call(field, words); field.dispatchEvent(new Event('input', { bubbles: true }))
await sleep(600)
const send = document.querySelector('.composer button.send:not([disabled]), button[aria-label="Send"]:not([disabled])')
const s = send.getBoundingClientRect()
const tap = new Touch({ identifier: 2, target: send, clientX: s.x + s.width / 2, clientY: s.y + s.height / 2, radiusX: 12, radiusY: 12, force: 1 })
send.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [tap], targetTouches: [tap], changedTouches: [tap] }))
await sleep(90)
send.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [tap] }))
send.click()
await until(() => [...document.querySelectorAll('.message')].some((m) => m.textContent.includes('Tag it as 1.4 too')))
await sleep(2000)

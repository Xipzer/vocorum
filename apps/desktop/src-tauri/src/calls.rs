//! The page's calls to the app. Tauri takes one that breaks on its way for a channel that is blocked, and sends it at once
//! another way (its ipc-protocol.js). A page that loads anew cuts off every call it still waits for, and the app did those
//! twice: what was sent went out a second time, for a page that is gone.

/// Once a call has come through, the channel is not blocked. One that breaks after that goes the other way only a moment later:
/// a page that is gone has no moments any more, and one that lives on still gets its answer (sign_in.rs). An answer is handed on
/// whole, as the cut may come in the middle of it.
/// By then the page may have said what overrules it (`OVER`): the old word is not sent again, or it would open the voice call he has
/// just left, or end the one he has just joined. A sign-in is overruled by its stop alone: another one may be refused, and then the
/// first is still waited for.
pub const SCRIPT: &str = r#"if (window === window.top) (() => {
  const send = window.fetch
  const OVER = {
    sign_in_page: ['sign_in_stop'], sign_in_next: ['sign_in_stop'], sign_in_stop: ['sign_in_page'],
    voice_open: ['voice_open', 'voice_close'], voice_close: ['voice_open'],
    events_subscribe: ['events_subscribe', 'events_unsubscribe'], events_unsubscribe: ['events_subscribe'],
    dock_unlock: ['dock_shut'], dock_shut: ['dock_unlock'],
    set_focus: ['set_focus'], set_badge: ['set_badge'], photos_ready: ['photos_ready'], page_sends: ['page_sends'],
  }
  const last = new Map()
  let open = false, said = 0
  window.fetch = function (to, ...more) {
    const sent = send.call(this, to, ...more), calls = window.__TAURI_INTERNALS__?.convertFileSrc?.('', 'ipc')
    if (!calls || typeof to !== 'string' || !to.startsWith(calls)) return sent
    const cmd = to.slice(calls.length), mine = ++said
    last.set(cmd, mine)
    return sent.then(async (answer) => {
      open = true
      return new Response(await answer.arrayBuffer(), { headers: answer.headers })
    }).catch(async (error) => {
      if (open) await new Promise((goes) => setTimeout(goes, 2000))
      if (open && OVER[cmd]?.some((other) => last.get(other) > mine)) return new Response('null', { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } })
      throw error
    })
  }
})()"#;

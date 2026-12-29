//! The page's calls to the app. Tauri takes one that breaks on its way for a channel that is blocked, and sends it at once
//! another way (its ipc-protocol.js). A page that loads anew cuts off every call it still waits for, and the app did those
//! twice: what was sent went out a second time, for a page that is gone.

/// Once a call has come through, the channel is not blocked. One that breaks after that goes the other way only a moment later:
/// a page that is gone has no moments any more, and one that lives on still gets its answer (sign_in.rs). An answer is handed on
/// whole, as the cut may come in the middle of it.
pub const SCRIPT: &str = r#"if (window === window.top) (() => {
  const send = window.fetch
  let open = false
  window.fetch = function (to, ...more) {
    const sent = send.call(this, to, ...more), calls = window.__TAURI_INTERNALS__?.convertFileSrc?.('', 'ipc')
    if (!calls || typeof to !== 'string' || !to.startsWith(calls)) return sent
    return sent.then(async (answer) => {
      open = true
      return new Response(await answer.arrayBuffer(), { headers: answer.headers })
    }).catch(async (error) => {
      if (open) await new Promise((goes) => setTimeout(goes, 2000))
      throw error
    })
  }
})()"#;

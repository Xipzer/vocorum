// A page the hub says something on in place of the app: the app's signed-out page in its look, with nothing of the app in
// it. No script, nothing fetched, in no frame, never kept.
import type http from 'node:http'

/** `body`: markup, with whatever is not written here through `xml`. */
export function sendSmallPage(res: http.ServerResponse, status: number, body: string) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="dark"><meta name="theme-color" content="#121214"><title>Vocorum</title>
<style>
  body { margin: 0; min-height: 100dvh; box-sizing: border-box; padding: 24px; display: grid; place-items: center; background: #121214; color: #a9aab1; font: 16px/20px "gg sans", system-ui, sans-serif; text-align: center }
  main { width: 100%; max-width: 480px; box-sizing: border-box; padding: 32px; background: #1a1a1e; border: 1px solid #35353b; border-radius: 8px; text-wrap: balance }
  h1 { margin: 0 0 8px; color: #fbfbfb; font-size: 24px; line-height: 30px }
  p { margin: 0 } p + p { margin-top: 12px }
  a { color: #4d96ee; overflow-wrap: anywhere } b { color: #fbfbfb }
  .button { display: block; margin: 24px 0; padding: 12px 16px; border-radius: 8px; background: #5865f2; color: #fff; font-weight: 600; text-decoration: none }
  code { color: #fbfbfb; font: 14px/20px ui-monospace, monospace }
</style>
<main>${body}</main></html>`)
}

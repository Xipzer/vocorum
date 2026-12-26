# UI bundles for the desktop app

The desktop app can take a new UI without a reinstall. The hub only stores and serves these bundles:
each one is signed outside the hub with a key the hub process never reads, and the app checks the
signature, the native shell range it names and every file's hash before loading it. So a hub that
was broken into can withhold a bundle, but cannot make a device run code.

## The folder

Point the hub at a folder the signer writes and the hub can only read, then restart it:

```sh
vocorum config set uiBundles /var/lib/vocorum-ui
vocorum restart
```

(`VOCORUM_UI_BUNDLES` in the hub's environment does the same and wins over the setting.) The folder
holds:

```
manifests/<seq>.json   the manifest, exactly the bytes that were signed
manifests/<seq>.sig    the detached ed25519 signature of those bytes, base64
bundles/<sha256>       the bundle archive, named by its sha256
files/<sha256>.br      one file of the bundle, brotli-compressed, named by the sha256 of what is in it
```

The signer writes the bundle, then the manifest, then the signature last: a manifest without its
signature is not offered yet. Without the setting, no bundle is offered.

`files/` is optional and holds what changed from one bundle to the next: a handful of files out of thousands,
a fifth of the archive. An app that runs an earlier bundle takes every file it has as the new manifest names it
from there and fetches only the others; when one of them is not in `files/`, it fetches the archive.

The manifest's fields are the app's business (sequence number, commit, shell range, hub API version,
the bundle's hash and each file's). The hub reads which commit it is, and the hash of its `index.html`:
when that is the page the hub serves itself, the screens of its version are out. `reach.screens` in
`GET /client/hub/update` says so to the device that updates the hub: `out`, `coming` (for eleven minutes
after the hub started) or `none`.

## Signing

The app takes a bundle only if its manifest is signed with the ed25519 key whose public half was
built into that app, so this is for a hub whose desktop apps you build yourself. The signer builds the
UI from a commit, packs `web/dist` as a gzip'd tar (paths relative to it, regular files only), writes
the manifest (`seq`, `commit`, `built_at`, `shell: {min, max}`, `hub_api`, `bundle_sha256`, `files`
with each file's sha256), and signs the manifest's exact bytes (`crypto.sign(null, bytes, key)` in
Node), writing the bundle, then each file the manifest before did not name with that hash to `files/`, then the manifest,
then the signature. Keep the private key where the hub
process cannot read it: a hub that can sign can push code to every device.

## Routes (any signed-in device)

- `GET /client/ui/manifest`: `{ seq, manifest, signature, hubApi }` for the highest signed sequence, or 404.
  `hubApi` (`HUB_API` in `src/ui-bundles.ts`) is raised whenever a client route changes in a way that
  would break a UI built before; the app takes a bundle only if its `hub_api` equals it.
  With `?above=<seq>` the answer is 204 when no higher one is signed: the app names the one it has.
- `GET /client/ui/bundle/:sha256`: the archive, immutable.
- `GET /client/ui/file/:sha256`: one file by the hash the manifest gives it, immutable, or 404. The app checks it
  against that hash, as it checks the archive's.
- `POST /client/ui/report {seq, commit?, status: loaded | refused | fell-back, reason?}`: what the device
  runs, a bundle it refused, or one that did not draw in time, and why. The hub keeps each device's last
  `loaded` (its seq, commit and when) and lists it with the device (`loaded` in `GET /client/devices`). The
  UI the shell names when it connects (`app.ui` there) is only what it would serve its page: the Updates
  page shows it as served, never as loaded.
  The app's shell reports what happened to it by the same route (`apps/desktop/src-tauri/src/page.rs`,
  `reports.rs`): `page-lost` (the page's process ended; the reason says why and which reload this is),
  `page-recovered` (the reloaded page drew), `gave-up` (two reloads within a minute did not load: the page is
  left until he comes back to the app), `process-failed` (Windows: another process of the web view failed,
  for example the GPU process, which WebView2 starts again by itself), `memory-warning` (iOS: the app's
  footprint and what is still available, in MB), `reconnected` (the hub is there again after more than three tries; the reason says how many, over how
  long, and how far they came), `sent-on` (iOS: what became of a request iOS was given for what he had sent when he left
  the app: status, bytes and seconds), `day` (iOS: what the app cost in a day, in iOS's own numbers; kept only of the hub owner's own devices, and only while
  he records) and `update-waits` (an unattended app update has waited a day
  because the device key cannot be read; the reason says for how long and which update). A report that could not be sent waits on the device and
  says how long ago it happened (`ago`, seconds). A `reason` is kept as plain words and numbers
  (`a-z A-Z 0-9 . , : ; ( ) -` and spaces, 400 characters); everything but `loaded` is written to the hub's log
  as `[ui] <device>: <status>: <reason>`.
- `GET /client/ui/reports` (hub owner): the newest sequence and each device's last 20 reports, device by
  device, oldest first (a device's last `loaded` is the bundle it runs).

A new signed manifest is announced to every device as the `UI_BUNDLE` event `{seq}` within 15 seconds,
and within a second while the screens of the hub's version are `coming`.

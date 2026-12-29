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
signature is not offered yet.

## Without a folder of your own

A hub that updates itself from the published Vocorum, and has no such setting, gets the publisher's pages: as it installs
a version, before it switches to it, and with a later look for updates if the page came out after the version. It takes the one that
`pages.txt` names for exactly that version; `pages.sig` beside it is by the key that signs the versions of the hub,
and the page's own signature, by the key of the apps, stands in the list. It keeps
the page in its own folder (`app-pages`, the last four, in no backup), and offers it once it runs that version. If there is no
page for it, or the page is not as it was signed, the apps keep the page they have, and the update goes on. A hub with
updates off asks for none.

`files/` is optional and holds what changed from one bundle to the next: a handful of files out of thousands,
a fifth of the archive. An app that runs an earlier bundle takes every file it has as the new manifest names it
from there and fetches only the others; when one of them is not in `files/`, it fetches the archive.
Either way it stores only what differs from the page built into the app, some ten files: the others it reads from the
app itself, each checked against the manifest as it is asked for.
Keep the files of earlier bundles there for some days, up to a size you choose, and their manifests too: of a file
that an app has in an earlier form the hub then sends only what differs (below). It makes that itself, as a bundle comes out,
from those the devices run and those they keep to move to (the last eight, of devices heard of within two weeks), so that it is
there when somebody opens the app; from any other one when the first app asks for it. It keeps it in its own folder
(`ui-differences`, at most 32 MB, the oldest go, in no backup).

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
  With `&from=<seq>`, a bundle whose manifest the app holds, the answer can have `difference` (base64) in place of
  `manifest`: what makes the new one from that one. The signature is the new manifest's, and the app checks it on what
  comes out.
- `GET /client/ui/bundle/:sha256`: the archive, immutable. The app keeps what came before a line broke and goes on from there with
  `Range: bytes=<n>-` (206, or 416 when there is nothing behind that); it begins anew at a hub that answers with all of it.
- `GET /client/ui/file/:sha256`: one file by the hash the manifest gives it, immutable, or 404. The app checks it
  against that hash, as it checks the archive's. `x-vocorum-size` says how many bytes go over the line, here and for the
  archive: the app fetches no more than some on mobile data while nobody uses it. With `?from=<sha256>`, the file the app has at the same place (the same
  path but for the build's hash in the name), the answer can have the status 226 and be what makes the new file from
  that one. The app checks what comes out against the same hash, and asks for the whole file when it does not match.
  The hub answers with the whole file, status 200, when it does not have the other one, when what differs is not
  clearly smaller, or when it takes longer than two seconds to make; a hub of before `from` always does.
- `POST /client/ui/report {seq, commit?, status: loaded | refused | fell-back, reason?}`: what the device
  runs, a bundle it refused, or one that did not draw in time, and why. The hub keeps each device's last
  `loaded` (its seq, commit and when) and lists it with the device (`loaded` in `GET /client/devices`). The
  UI the shell names when it connects (`app.ui` there) is only what it would serve its page: the Updates
  page shows it as served, never as loaded.
  The app's shell reports what happened to it by the same route (`apps/desktop/src-tauri/src/page.rs`,
  `reports.rs`): `page-lost` (the page's process ended; the reason says why and which reload this is),
  `page-recovered` (the reloaded page drew), `gave-up` (two reloads within a minute did not load: the page is
  left until he comes back to the app), `stood-still` (the page answered nothing for 15 seconds after he pressed or typed; the reason
  says at what kind of place, when it answered again, and on Linux what it did and that it was loaded anew), `process-failed` (Windows: another process of the web view failed,
  for example the GPU process, which WebView2 starts again by itself), `memory-warning` (iOS: the app's
  footprint and what is still available, in MB), `reconnected` (the hub is there again after more than three tries; the reason says how many, over how
  long, and how far they came), `sent-on` (iOS: what became of a request iOS was given for what he had sent when he left
  the app: status, bytes and seconds), `day` (iOS: what the app cost in a day, in iOS's own numbers; kept only of the hub owner's own devices, and only while
  he records), `strain` (iOS, kept as `day` is: the app stood still for a quarter of a second or more, wrote more than a gigabyte in a day or worked too
  much, and the places in the app where iOS found it), `night` (iOS, kept as `day` is: what the app fetched when iOS woke it with nobody there, in
  bytes and seconds, and how often it was woken) and `update-waits` (an unattended app update has waited a day
  because the device key cannot be read; the reason says for how long and which update). A report that could not be sent waits on the device and
  says how long ago it happened (`ago`, seconds). A `reason` is kept as plain words and numbers
  (`a-z A-Z 0-9 . , : ; ( ) -` and spaces, 400 characters); everything but `loaded` is written to the hub's log
  as `[ui] <device>: <status>: <reason>`.
- `GET /client/ui/reports` (hub owner): the newest sequence and each device's last 20 reports, device by
  device, oldest first (a device's last `loaded` is the bundle it runs).

A new signed manifest is announced to every device as the `UI_BUNDLE` event `{seq}` within 15 seconds,
and within a second while the screens of the hub's version are `coming`.

## What differs

Between two builds a page's program differs in a few lines and in thousands of its short names, which the build gives
out anew. So the old file is copied in long parts, and in these some names become others (`src/ui-difference.mjs`
writes it, `apps/desktop/src-tauri/src/difference.rs` reads it). A number is written in seven bits a byte, the lowest first;
the top bit says that another byte follows. First come three numbers, the sizes of the first three parts, then the parts:

1. The steps, three numbers each: how many new bytes come first; where the copy begins in the old file, counted from the
   end of the last copy plus those new bytes (0, -1, 1, -2 ... are written 0, 1, 2, 3 ...); how many bytes are copied.
2. For each name that changes: how many names before it, since the last one that did, do not.
3. What these names become, a space between two.
4. The new bytes. What is left of them after the last step ends the file.

A name is a whole word of at most three letters, digits, `_` and `$` in a copied part. It becomes what the same name became the
last time, and itself until then; the second and third part say where it becomes something else from there on.

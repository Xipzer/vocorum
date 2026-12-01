# UI bundles for the desktop app

The desktop app can take a new UI without a reinstall. The hub only stores and serves these bundles:
each one is signed outside the hub with a key the hub process never reads, and the app checks the
signature, the native shell range it names and every file's hash before loading it. So a hub that
was broken into can withhold a bundle, but cannot make a device run code.

## The folder

Set `uiBundles` in `config.json` (or `VOCORUM_UI_BUNDLES`) to a folder the signer writes and the hub
can only read:

```
manifests/<seq>.json   the manifest, exactly the bytes that were signed
manifests/<seq>.sig    the detached ed25519 signature of those bytes, base64
bundles/<sha256>       the bundle archive, named by its sha256
```

The signer writes the bundle, then the manifest, then the signature last: a manifest without its
signature is not offered yet. Without the setting, no bundle is offered.

The manifest's fields are the app's business (sequence number, commit, shell range, hub API version,
the bundle's hash and each file's); the hub does not read them.

## Routes (any signed-in device)

- `GET /client/ui/manifest`: `{ seq, manifest, signature, hubApi }` for the highest signed sequence, or 404.
  `hubApi` (`HUB_API` in `src/ui-bundles.ts`) is raised whenever a client route changes in a way that
  would break a UI built before; the app takes a bundle only if its `hub_api` equals it.
- `GET /client/ui/bundle/:sha256`: the archive, immutable.
- `POST /client/ui/report {seq, commit?, status: loaded | refused | fell-back, reason?}`: what the device
  runs, a bundle it refused, or one that did not draw in time, and why.
- `GET /client/ui/reports` (hub owner): the newest sequence and each device's last report.

A new signed manifest is announced to every device as the `UI_BUNDLE` event `{seq}` within 15 seconds.

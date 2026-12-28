# Vocorum apps

The desktop apps (Windows, macOS, Linux) and the iPhone app. They are one small
Rust program built with [Tauri 2](https://tauri.app) around the same web UI the
hub serves, so every screen looks the same as in the browser.

## How it works

- **The UI is built into the app, or comes signed.** The page lives on the
  app's own origin (`hub://localhost`, or `https://hub.localhost` on Windows)
  under a strict Content Security Policy: scripts only from that origin, no
  frames, no service worker, and no navigation to any other origin. Its files
  are the ones built into the app, unless the hub offers a newer UI bundle
  signed with the key compiled into the app (`src-tauri/src/bundles.rs`,
  `docs/ui-bundles.md`): the app checks the signature, the app versions it is
  for and every file's hash before serving it from that same origin, and goes
  back to the last good UI if a new one does not start. A build without that
  key takes no bundles. Web links open in your browser; files from the hub are
  saved to Downloads, written as they arrive.
- **Vocorum Live is the exception, on purpose.** A separate developer build
  (`VOCORUM_LIVE_URL` at build time, its own name and data) takes its page from
  a hot-reload dev server on the same computer, so UI edits show in seconds.
  Ordinary builds have no such path.
- **Rust talks to the hub, the page never does.** Requests to `/client/*` and
  `/attachments/*` are passed to the hub by the app, which drops cookies and
  adds its own token. The page holds no credential.
- **TLS trusts only your hub's CA.** The pairing link carries the CA's SHA-256.
  The app fetches the CA from the hub's enrolment port, checks the hash, then
  trusts that CA and nothing else. The hub's name resolves to the address in the
  link, so no DNS profile, hosts file or certificate profile is needed on any
  device.
- **A device key instead of a passkey.** Passkeys do not work inside app
  webviews. At pairing the app makes an Ed25519 key, keeps the private half in
  the OS keychain (Keychain on macOS and iPhone, Credential Manager on Windows,
  the Secret Service on Linux) and gives the hub the public half. To sign in it
  signs the hub's challenge and gets a 12 hour token, kept in memory only. No
  cookies means no CSRF.
- **Alerts come over the app's own connection.** The app holds the hub's event
  socket in Rust, so it keeps working with the window closed. Closing the window
  frees it entirely; only the tray icon and that connection stay (a few MB).
  The hub sends `NOTIFY` events under the same rules as Web Push, and the app
  shows them as system notifications.
  An alert that names the picture of who wrote it (`picture`, a path of the hub
  under `/client/`) shows it round beside the words. It waits at most 1.5 seconds
  for it (`src-tauri/src/alert_picture.rs`).
- **Native bits:** system notifications, the microphone for voice notes (asked
  for only while recording), the system file picker, a tray icon, and an
  optional "Open at login" in the tray menu.

## Pairing

On the hub machine:

```bash
vocorum pair laptop --app
```

It prints a `vocorum://pair?...` link and a QR code. Scan the code in the app and
the device is added. Or open the link on the device, for example with the
iPhone's camera: an app with no hub yet adds the device at once, and one that has
a hub asks first. A link pasted into the app waits for **Add this device**. A
code of six letters typed there goes with its last letter, once; after that it
waits for the button too.

For the app on the hub's own computer, including the Windows side of a PC whose
hub runs in WSL, add `--here`:

```bash
vocorum pair desktop --app --here
```

That link points the app at the hub over this computer's loopback, so it needs
no network at all. Any program on the computer can reach that port; the paired
device's key is what keeps them out.

## Building

The app needs the web UI built into `apps/desktop/dist` first:

```bash
pnpm build:app-web
```

Then, in `apps/desktop/src-tauri`, with Rust and the Tauri CLI (`cargo install tauri-cli --locked`):

```bash
cargo tauri build            # this machine's installers
cargo tauri ios build        # iPhone, on a Mac with Xcode
```

What each system needs:

- **Linux:** `pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`.
  Builds a `.deb` and an AppImage.
- **Windows:** the Visual Studio C++ Build Tools. Builds a per-user installer
  (no admin needed). WebView2 ships with Windows 10 and 11; the installer fetches it from
  Microsoft where it is missing, and the app says so if it was removed later.
- **macOS and iPhone:** Xcode. Builds a `.app` and a `.dmg`, and the iPhone app.
  `bash ios-icons.sh install`, run in `src-tauri` after `cargo tauri ios init`, gives the iPhone
  app Vocorum's icons and launch screen in place of Tauri's.
  For alerts that arrive while the iPhone app is closed, run
  `python3 alerts/ios/project.py <version> <build number>` between
  `cargo tauri ios init` and `cargo tauri ios build`. It needs `xcodegen` and an Apple
  developer account with push notifications on for the app, and the hub needs that
  account's key (`vocorum apple-key`).

The Windows installer can also be built on Linux with
[cargo-xwin](https://github.com/rust-cross/cargo-xwin) (it fetches Microsoft's
CRT and SDK, under Microsoft's licence), clang, lld and NSIS:

```bash
XWIN_ACCEPT_LICENSE=1 cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
```

## Known limits

- **iPhone alerts:** iOS suspends an app's connection soon after it leaves the
  screen, so the iPhone app alone shows none then. Use the web app on the Home
  Screen for alerts, or give the hub a key of your own for Apple's push service
  (`vocorum apple-key`).
- **Approvals on Linux:** there is no OS check before a key is used, so Linux
  apps approve with a passkey in a browser.
- **Unsigned installers:** releases are not code signed by a public
  certificate authority. Before you run one, check that its SHA-256 matches
  the one on your hub's setup page. If Windows stops it, choose More info,
  then Run anyway. If macOS blocks it, open System Settings > Privacy &
  Security and choose Open Anyway. Updates after that don't ask, and every
  update is checked against the publisher key.
- **Linux updates:** the AppImage updates itself in place. The `.deb` updates
  too, but asks for your password, because installing a package needs root.

## Releases

The app asks its hub for a newer version when it starts and every hour. When a
signed update is ready, a green button appears in the title bar (Windows and
macOS) and the tray menu offers **Restart to update**; either installs it and
restarts. **Check for Updates…** in the tray menu or the Mac app menu, or
**Check now** in Settings > Updates, asks the hub now and installs what it
finds: the hub's own update first when you are its owner, then the app's. With
automatic updates on, an
update installs while the window is closed, or once nobody has touched the app
for five minutes (never during a call or a recording). The app comes back as it
was: in the tray, or with its window at the same place, without taking focus.

Closed, the window's page ends and the app stays in the tray. The next window
opens where the last one was left (on Linux: at its size), or in the middle of
the first screen when that one is gone. While a call runs or a file is still
going up, a closed window only goes out of sight, and ends once that is over;
opened before, it is the same page. In a call the tray icon has a green dot (on
a Mac the words "In a call"), and its menu has **Leave Call**. **Quit** there
ends everything, a call too.

`apps/desktop/scripts/release.sh linux|windows|macos [out-dir]` builds the
installers and writes `SHA256SUMS`. Builds are repeatable: the Rust version is
pinned in `src-tauri/rust-toolchain.toml`, dependencies come from the lock
files, `SOURCE_DATE_EPOCH` comes from the commit and build paths are remapped
out of the binary. Two clean Linux builds of the same commit give the same
binary, byte for byte.

With `VOCORUM_UPDATER_PUBKEY` set the app accepts updates signed by that key;
with `TAURI_SIGNING_PRIVATE_KEY` as well, the build also writes the `.sig`
files. Publish a release on your hub with `vocorum apps publish <dir>`: paired
apps then update from the hub itself, and the hub's setup page offers the
installers to devices holding a valid pairing code. Nothing is fetched from
any other host.

## Unit tests

The shell's own logic (the signed UI bundles, the pairing link, the page's policy, what a lost page
process leads to, the feature list of each system) has unit tests beside the code, in
`apps/desktop/src-tauri/src`. From the repository's root:

```sh
pnpm test:shell
```

It runs `cargo test --locked --lib` in `apps/desktop/src-tauri`, every test, after building the web
UI into `apps/desktop/dist` if it is not there (Tauri compiles the app against that folder). It needs
what a build of the app for this machine needs (see Building) and takes no hub and no window. Run it
before building a release: `pnpm test` (the hub and the pages) does not run it.

## End-to-end tests

`tests/apps-e2e/run.ts` checks a release build against a throwaway hub:
pairing, sending, receiving, a native notification, memory budgets, and with
`--from` an update from an older release to this one.

```sh
node --import tsx tests/apps-e2e/run.ts --platform linux --release <dir> [--from <older AppImage>]
node --import tsx tests/apps-e2e/run.ts --platform windows --release <dir> [--from <older installer>]
```

Linux drives the app with `tauri-driver` and `WebKitWebDriver`
(`webkit2gtk-driver`), in its own D-Bus session. Windows runs from WSL with
node installed on Windows: it installs the build, opens WebView2's debugging
port on localhost only, and reads notifications back from Windows. Every run
keeps its data, device key included, in its own folder (`VOCORUM_DATA_DIR`),
and its window opens behind what you are doing.

On a PC where you have Vocorum installed, the Windows run never touches it: set
`VOCORUM_E2E_EXE` to the release's built `vocorum-app.exe` and that program runs
beside yours from the test folder. Installing, updating and the notification
are then reported as skipped, because they would replace or speak as your app.

## Per system notes

- **Windows (WebView2):** Chromium based, so it behaves like Chrome.
- **macOS and iPhone (WebKit):** behaves like Safari. The microphone needs the
  usage text in `Info.plist`, which is included. WebKit holds what a page draws
  itself near 60 pictures a second, on a 120 Hz screen too; the app turns that
  off where WebKit has the switch (`src-tauri/src/full_rate.rs`), and the page's
  root says whether it took (`data-full-rate`). A small sign that runs without
  an end (an agent's ring, his dots) is held to 30 on an iPhone or iPad
  (`photos/ios/Sources/Signs.swift`), or it would keep the whole screen at 120;
  `data-slow-signs` says it did.
- **Linux (WebKitGTK):** the most fragile engine. The app turns on WebKitGTK's
  media stream setting so voice notes work. It also turns off WebKitGTK's GPU
  compositing, which falls back to software GL on many machines and then costs
  whole cores per animation (`VOCORUM_GPU=1` turns it back on), and looping
  animations step at a few frames a second. What moves once moves at the
  screen's full rate, as on a Mac (`full_rate.rs`); WebKitGTK knows that rate
  since 2.44, and an older one draws at 60. Without a Secret Service (for
  example on WSL or a bare window manager) the device key falls back to a 0600
  file in the app's config folder.

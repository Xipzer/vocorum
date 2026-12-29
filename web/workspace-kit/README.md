# Workspace starter kit

Styles and a small script that make an agent's HTML page in the Workspace look like Vocorum:
the app's colours and font, tables, buttons, form fields, cards, callouts, charts, Briefings
(v2 on), and a bridge for buttons that talk back to the agent. Using it is optional. A page that
ignores it still works.

The newest version is **v4**: plain HTML, with no class and no style of the page's own, in the app's look (below, "Plain
HTML"). It is a thin layer over **v3**, which is v2 with the Briefing drawn decision first (below, "Briefings").
**v2** is v1 and the Briefing, a green go button (`vk-btn-go`), and controls that turn off on an
earlier version of the page. Name `/kit/v4/` in new pages; pages on an earlier
one keep drawing as they did.

Pages run in a sandboxed iframe on the hub's content host, with no network: no CDNs, no fetch,
no outside images or fonts. The kit is served by that same host, so it is the one thing a page
can load besides what it has inline.

## Plain HTML (v4)

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Boats</title>
<link rel="stylesheet" href="/kit/v4/kit.css">
<script type="module" src="/kit/v4/kit.js"></script>
<body class="vk"><main>…</main></body>
</html>
```

Five agents asked for five ordinary pages searched the whole disk for the kit's source, read all of it, and still built by
hand what every page needs. So v4 takes the HTML itself:

| Written | Drawn |
| --- | --- |
| `<main>` | The page: its edges, at most 840 wide (`class="vk-page"`: 1200) |
| `<table>` | A card of rows. Columns of numbers stand at the end; on a phone too narrow for one with long words each row is a block with the columns' names; any other slides in its place, its first column in sight. `class="vk-sortable"` sorts |
| `<dl>` | Name and value, a row each |
| `<ul class="vk-rows">` | Rows of one card: `<li><span>Name<small>under it</small></span><button>…</button></li>` |
| `<article>` | A card |
| `<details>` | The app's row that folds |
| `<form>`, `<label>Name <input></label>` | The words over their field; `<input type="checkbox" role="switch">` is the app's switch |
| `<fieldset>` of radios | A few short words on one line with the accent under the chosen one, else a row each |
| `<button>` | Grey; the one that sends its form green, and so is `vk-btn-primary` |
| `<progress>`, `<meter>` | The app's track; a meter is green, amber or red by its `low`, `high` and `optimum` |

A `data-vk-action` says beside itself what became of a press ("Sent.", or why not); a page that says it in its own words calls
`preventDefault()` on `vk:result`. `data-vk-clear` on a form empties it once it was sent, for one entry after the other. What he filled in into a form with `data-vk-action` is kept on his device until it is
sent, over a new version of the page too; passwords (also once shown as text), codes, card numbers and files never are. Nothing is written as capitals, and a graph has
one hue: a second and third series are grey and white.

Everything below holds for v4 as well, by the same names, but Briefings and comparisons, which the hub and Kimaki make on v3.

## Use it

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Deploy dashboard</title>
  <link rel="stylesheet" href="/kit/v4/kit.css">
  <script type="module" src="/kit/v4/kit.js"></script>
</head>
<body class="vk">
  <main class="vk-page vk-stack">…</main>
  <script type="module">
    import { vk } from '/kit/v4/kit.js'
    vk.chart('#sales', { type: 'bar', labels: ['Mon', 'Tue'], series: [{ name: 'Orders', values: [12, 19] }] })
  </script>
</body>
</html>
```

- Always name a version (`/kit/v4/`), never `/kit/latest/`: a page is never rebuilt, and a
  pinned version keeps drawing the same for as long as the page exists.
- Put `class="vk"` on `<body>`. Bare elements inside it (headings, paragraphs, lists, links,
  `code`, `pre`, `kbd`, `blockquote`, `hr`, inputs, selects, textareas, checkboxes, radios) get
  the app's look. Every `vk-*` class beats those defaults.
- Inline `<style>` and `<script>` are allowed. Images must be inline (`data:` or `blob:`).
- `sample.html` beside this file uses everything below.

## Theme

`kit.css` sets the app's colour tokens as `--vk-*` custom properties on `:root`. Pages follow the
host only, through the bridge, which sets `data-theme` on `<html>`; the system's light or dark
preference is ignored.

- **v2 on** takes the app's own theme ids: `vocorum` (ours, the default), `light`, `ash`, `dark`
  (Discord's Dark, once called OG) and `onyx`, each with its values from the app's theme sheets
  (Light from the measured table its sheet is made from). Every colour is a token per theme,
  overlays included (`--vk-overlay-rgb`), so nothing is drawn white on white under Light. An id
  the kit does not know draws as `vocorum`.
- **v1** keeps its words for good: `dark` is ours and `og` is Discord's dark look. The Workspace
  maps the app's themes to them for v1 pages (Discord's dark themes as `og`, Light as ours).

| Variable | Use |
| --- | --- |
| `--vk-bg-0` … `--vk-bg-4` | Surfaces, darkest (most recessed) to most raised |
| `--vk-surface`, `--vk-card`, `--vk-raised` | Page background, card, floating piece |
| `--vk-text-strong`, `--vk-text`, `--vk-text-muted`, `--vk-text-faint`, `--vk-text-quiet` | Text, strongest to quietest |
| `--vk-line`, `--vk-line-strong`, `--vk-line-card`, `--vk-line-raised` | Rules and borders |
| `--vk-accent`, `--vk-accent-rgb`, `--vk-accent-ink`, `--vk-accent-text` | Brand fill, as `r g b`, text on it, accent as text |
| `--vk-ok`, `--vk-warn`, `--vk-danger`, `--vk-danger-text`, `--vk-link`, `--vk-pink`, `--vk-cyan` | Signals |
| `--vk-waiting` (v3) | What waits for an answer: the app's amber for it |
| `--vk-graph` (v3) | What is counted or timed, drawn: the accent |
| `--vk-series-1`, `--vk-series-2`, `--vk-series-3` | Chart series, the accent first |
| `--vk-fill-hover`, `--vk-fill-selected`, `--vk-fill-press` | State overlays |
| `--vk-r-inline` (4), `--vk-r-control` (8), `--vk-r-card` (8), `--vk-r-float` (12) | Radii |
| `--vk-font`, `--vk-mono`, `--vk-control` (32) | Type and control height |

The font is Inter, bundled in the kit (`/kit/v1/fonts/`, SIL Open Font License, licence beside it).

## Classes

**Layout:** `vk-page` (centred, padded), `vk-stack` (column, 16px gaps), `vk-row` (wrapping
row, 8px gaps), `vk-spacer` (pushes the rest of a row right), `vk-grid` (auto-fitting cards),
`vk-grid-2`, `vk-grid-3`, `vk-grid-4` (fixed columns that fold on narrow screens), `vk-span-2`.

**Text:** `vk-muted`, `vk-faint`, `vk-small`, `vk-mono`, `vk-tabular`, `vk-text-ok`,
`vk-text-warn`, `vk-text-bad`, `vk-text-accent`.

**Cards:** `vk-card`, `vk-card-head` (title row), `vk-card-title`. Status cards:
`vk-card vk-stat` holding `vk-stat-label`, `vk-stat-value`, `vk-stat-note`. From v3 on a card
can show its state as its left edge, as in the app: `data-edge` on the card, one of `info`, `running`, `waiting`,
`stale`, `done`, `failed` or `idle`.

**A bar at the foot:** `vk-card vk-footbar` (v3 on) stays a little above the edge of the view while the
page goes on under it, with the page's own colour below it: with a `position: sticky` of your own,
cut-off words show in that strip. The Briefing's answers bar is one.

**Callouts:** `vk-callout` plus `vk-callout-info`, `vk-callout-ok`, `vk-callout-warn` or
`vk-callout-bad`; `vk-callout-title` for a bold first line.

**Badges and pills:** `vk-badge` (square corners) or `vk-pill` (round), plus `-accent`, `-ok`,
`-warn`, `-bad` (`vk-badge-ok`, `vk-pill-warn`, …); add `vk-dot` for a status dot.

**Buttons:** `vk-btn` plus `vk-btn-primary`, `vk-btn-secondary` (the default look),
`vk-btn-go` (v2 on: green, for approve, confirm and go), `vk-btn-danger` or `vk-btn-ghost`. Two heights, the
app's own, on every screen: 32, and 40 for one that stands alone, at the foot of a form (`vk-btn-lg`) or over the
full width (`vk-btn-block`, or directly in a `vk-form`). `vk-btn-sm` of older pages is 32 as well. Never set a height
yourself: on touch screens a finger takes each over 44px, which is not drawn. Fields are 44px tall there.

**Forms:** `vk-form` (column of fields), `vk-field` (a `<label>` wrapping `vk-label`, the control
and an optional `vk-hint`; add `vk-field-error` to mark it wrong), `vk-input`, `vk-select`,
`vk-textarea`, `vk-check` (a `<label>` wrapping a checkbox or radio and its text), `vk-fieldset`.

**Tables:** wrap in `vk-table-wrap` (scrolls sideways, card border), table `vk-table`, with
`vk-table-zebra` for stripes and `vk-table-compact` for tight rows. Put `vk-num` on number
cells and their header: right-aligned, tabular figures, and sorted by value. `vk-wrap` lets a
long text column wrap. Add `vk-sortable` to the table to sort it by clicking a header (first
click on a number column sorts largest first); `data-sort="…"` on a cell sorts by that value
instead of its text, and `data-sortable="false"` on a header leaves that column alone.

**Charts:** `vk-chart` (kit.js adds it), see below.

## Script

`kit.js` is an ES module with no dependencies that never touches the network. On load it makes
`table.vk-sortable` sortable, draws `[data-vk-chart]` elements, and greets the Workspace. It
exports `vk` and also sets `window.vk`.

### Charts

```js
vk.chart('#builds', {
  type: 'line',                       // or 'bar' (grouped bars)
  labels: ['Mon', 'Tue', 'Wed'],
  series: [                           // up to 3, in --vk-series-1..3
    { name: 'Median', values: [3.6, 3.8, 3.7] },
    { name: 'Slowest', values: [6.1, 7.4, 6.8] },
  ],
  height: 220,                        // optional, px
  format: (v) => `${v} min`,          // optional, tooltip values
  axisFormat: (v) => `${v}`,          // optional, y axis
  zero: true,                         // optional, start a line chart's axis at 0 (bars always do)
})
```

It draws an SVG with axes, grid lines, a legend for more than one series and a tooltip on
hover, and redraws when its box resizes. It returns `{ update(spec), destroy() }`. Without
script, put the spec in the element:

```html
<div data-vk-chart>
  <script type="application/json">{ "type": "bar", "labels": ["A", "B"], "series": [{ "name": "n", "values": [1, 2] }] }</script>
</div>
```

Tables can also be wired by hand: `vk.sortable(table)`, `vk.sortTable(table, column, 'ascending' | 'descending')`.
For content added after load, call `vk.init(element)`.

### Briefings (v2 on)

```html
<script type="application/json" data-vk-briefing>{"title":"Where things stand","sections":[…]}</script>
```

or `vk.briefing(element, spec)`. The JSON is the `briefing` skill's; what the person sees and what
the agent gets are in [docs/briefing.md](../../docs/briefing.md). The model is `/kit/v3/briefing.js`
(`src/briefing.ts` with its types taken out: do not edit it by hand; `node scripts/kit-briefing.mjs`
writes it into the newest version, and v2 keeps the copy it was served with).

**v3 draws the decision first.** While there is something to answer, the stat tiles follow the
last section that asks (in v2 they lead), so the first screen holds the heading, the callouts and
the first question with its choices. With nothing to answer (a report, one opened again after it
was sent, an earlier version) the tiles lead as before. The order is set as the page opens and a
Send moves nothing. The answers bar on a narrow page is two short rows until something is answered
(the line about what is left open comes with the first answer or with Review), and it never lies
over what is being answered: what comes before the bar has a `scroll-margin-bottom` of the bar's
height, so a focused or scrolled-to control stops above it, and a choice, Change, Skip or a box
that would end under the bar is moved clear. A tile's
figure, label and note wrap inside it. A page that is not a Briefing draws the same in v2 and v3.

### Several things compared (v3)

```html
<script type="module" src="/kit/v3/compare.js"></script>
<script type="application/json" data-vk-compare>{"title":"Five flats","facts":[…],"things":[…]}</script>
<p data-vk-compare-else>The comparison did not load.</p>
```

The page loads `compare.js` itself, which draws every such script in its place and brings its `compare.css`: `kit.js` knows
nothing of it, as a device may still hold an older one. The line after it goes when the page is drawn. Kimaki makes such a
page from a small `.json` of the agent's ([docs/compare.md](../../docs/compare.md)).

### Pictures (v2 on)

Every picture a page draws opens in the kit's viewer on a tap or click, and zooms INTO its own
pixels so a dense screenshot can be read: two fingers or the wheel (a trackpad's pinch too) zoom
about the point under them, a double tap or double click goes to full size and back, a finger or
the mouse moves it, a swipe steps to the next or (downwards) closes, Escape or a tap beside it
closes; `+`, `-` and `0` zoom from the keyboard. Pictures in a link or button are left alone, as is
anything under `data-vk-no-zoom`, and so are small ones (under 160 px). `vk.viewer([{src, caption}],
index)` opens it from a script. The gestures are the app's own viewer's (`web/src/pinch.ts`); the
viewer is `web/src/kit-viewer.ts`, served as `/kit/v<N>/viewer.js` and `pinch.js` (v2 on) with their
types taken out (`node scripts/kit-shared.mjs`; `tests/kit-viewer.browser.test.ts` fails while they
differ). v1 keeps drawing as it did: pages that want the viewer use v2 or later.
Carry pictures at full resolution: the viewer can only show what is there.

### Talking to the agent

```js
const reply = await vk.send('approve', { id: 42 })   // a named action, data at most 2 KB of JSON
await vk.message('Why did the 14:20 deploy fail?')   // put text in the person's message box
await vk.openLink('https://example.com')             // the Workspace asks before opening it
vk.onContext((context) => { /* theme, displayMode, … */ })
```

Each resolves to `{ ok: true, result }` or `{ ok: false, error }` and never throws. An action
goes to the agent that wrote the page as a new turn; a message is put in the person's message
box and only goes out when they press Send. Opened outside the Workspace (no parent page), every
call answers `{ ok: false, error: 'No Workspace is listening.' }` and posts nothing.

Without script:

```html
<button class="vk-btn vk-btn-primary" data-vk-action="deploy" data-vk-data='{"branch":"main"}'>Deploy</button>
<button class="vk-btn" data-vk-message="Explain the failing test">Ask</button>
<form data-vk-action="schedule">…<button class="vk-btn vk-btn-primary">Schedule</button></form>
```

A form with `data-vk-action` sends its fields as the data (a submit button's own
`data-vk-action` and `data-vk-data` override the form's). While a call is out, the element has
`aria-busy="true"`; afterwards `data-vk-state="sent"` or `"failed"`, and a `vk:result` event
bubbles from it with the reply as `detail`.

One press is one send, in every version. While a call is out a second press of the same button, or
a second submit of the same form, is not sent. A held Enter or Space counts once: a repeated key on
a button or a link does nothing (Space never presses a link, so held on one it goes on scrolling), and
a held Enter in a field of one line does not send its form again (a text of several lines keeps its
new lines, every field its spaces). A control of your own
that should step while the key is held (next, previous) says so with `data-vk-key-repeat`, on
itself or on its group.

### The bridge, for the Workspace side

JSON-RPC 2.0 over `postMessage` to `window.parent`, a subset of MCP Apps (protocol `2026-01-26`):

| From the page | When | params |
| --- | --- | --- |
| `ui/initialize` (request) | on load | `{ appInfo: { name: <title>, version: 'vocorum-kit-v1' }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }, protocolVersion }` |
| `ui/notifications/initialized` | after the host answers | `{}` |
| `vocorum/action` (request) | `vk.send` | `{ name, data }` |
| `ui/message` (request) | `vk.message` | `{ role: 'user', content: [{ type: 'text', text }] }` |
| `ui/open-link` (request) | `vk.openLink` | `{ url }` |
| `vocorum/open-newest` (request, v2 on) | `vk.openNewest` | `{}` |
| `vocorum/tip` (request, v2 on) | the picture viewer told how to zoom, or he zoomed | `{ id: 'viewer-zoom', done }` |
| `vocorum/briefing/state` (request, v2 on) | a Briefing loads | `{ id }`; answers `{ draft, sent }` |
| `vocorum/briefing/draft` (request, v2 on) | an answer changes | `{ id, picks }` |
| `vocorum/briefing/send` (request, v2 on) | Send | `{ id, briefing, picks }`; answers `{ sent: { v, at, picks } }` |

The page reads `hostContext` from the `ui/initialize` answer and from
`ui/notifications/host-context-changed`; `theme` sets `data-theme` (v2 on: the app's id; v1:
`og`, or `dark` for any other value). The Workspace tells each page its theme in the words of the
kit version the page named in `ui/initialize` (`appInfo.version`, `vocorum-kit-v3`). `tips` lists the tips still to be shown to this person (`viewer-zoom`: the line in the picture viewer; without it the
viewer says nothing). `workspace: { v, newest }` says which version is shown: on an earlier
one, v2 and later turn off every `data-vk-action` button and Briefing, titled "Answers go from the
newest version".

`ui/message` carries `content` as a list of content items, as the MCP Apps SDK sends it (the
spec's text shows a single item). The host must accept a list; the kit sends one text item.
It answers `ping` and `ui/resource-teardown` with `{}`. Requests the host does not answer settle
as failed after 15 seconds (3 for the greeting). Messages are only accepted from the parent window.

A page comes back as he left it: its scroll, what he typed and what he opened, by pressing the same things again
(`web/public/page-frame.js`). Until he then presses something himself, `ui/message`, `ui/open-link`, `vocorum/action` and
`vocorum/briefing/send` are refused with "Not now.", so a page that asks by itself has to ask again after his press.

### Serving it

The content host serves `/kit/v<N>/…` with `Cache-Control: public, max-age=0,
stale-while-revalidate=31536000` and an ETag that is the file's own sum: a device draws with the
copy it kept and asks behind it whether that is still the file (a 304 with no body when it is),
so a fix made inside a version reaches every device one open after the fix. With the hub out of
reach the kept copy still draws the page. The page's origin is opaque
(sandbox without `allow-same-origin`), so module scripts and fonts load with CORS: the kit's
responses need `Access-Control-Allow-Origin: *`.

## Versions

- v4 holds only what it draws otherwise: `kit.css` imports v3's and `kit.js` v3's script (`kit.js?parts`, the address the hub
  gives it, `src/page-parts.ts`). A fix in v3 reaches both. The hub's answer to a page on an earlier version names the newest.

- `web/workspace-kit/v<N>/` is the source of version N, committed as served. `pnpm build:web`
  copies every version folder to `web/dist/workspace-kit/v<N>/` and writes
  `web/dist/workspace-kit/manifest.json`: `latest`, and each version's files with bytes and sha256.
- A page names its version and is never rebuilt, so **anything that could change how an
  existing page draws goes into a new version beside the old one** (copy `v2` to `v3` and change
  `v3`). Old versions stay in the source and in dist for good. A fix inside a published version
  reaches every device one open later (see Serving it), so it changes every page that names
  that version: only a fix those pages should all take goes there. v3 exists for that reason: the
  Briefing's new order redraws every Briefing, so it could not go into v2.
- The pages the hub makes itself (a Briefing published as JSON, `briefingPage` in
  `src/briefing.ts`) name the newest version. One published before keeps the version it named and
  draws as it did, until its agent publishes it again.
- Additive fixes may stay in the same version: a new class, a new function, a bug fix that only
  makes broken output right.
- Bundled libraries are pinned copies inside the version folder with their licence beside them.
  v1, v2 and v3 have none beyond the Inter font.

# Briefing

A Briefing is one page beside the thread that gathers everything the person needs from an agent
at once: where things stand, what landed, what failed, what is waiting and what happens next,
together with every decision and piece of feedback the agent wants, answered in place and sent
once. The format is the `briefing` skill's (its `briefing.py` and `example.json`); this is the same
JSON drawn by Vocorum itself, with the same answers.

What the person sees:

- **The decision first.** While there is something to answer: a heading and a line under it,
  **callouts** for what is not done or not verified, then the section that asks, so the first
  screen of a phone holds the first question, its explanation and its choices. The **stat tiles**
  (2 to 4 numbers) follow the last section that asks, above the report. A Briefing with nothing to
  answer (a report, or one opened again after it was sent, or an earlier version) leads with the
  tiles, under the heading. A Send moves nothing: the order is set as the page opens.
- **Sections** in the order given (Needs you, Fixed and live, Built and waiting, Bugs, Not built
  yet, Backlog), each a grid of cards with a badge, text, bullets and pictures. Pictures and
  before/after pairs enlarge on a tap; a phone's shot is drawn narrow. Put the section that asks
  first: the page keeps the sections in the order they were written.
- On items that ask: **choices** (the go option green), **boxes** to tick, a **written** answer,
  and **Skip**. A choice collapses to "Chose X" with **Change**; boxes and words stay in reach.
- **Your answers** right after the section that asks: it counts and lists the answers, stays at
  the foot of the view while the person answers, and folds its list behind **Review** on a phone.
  There, until something is answered, it is two short rows (its title, the count and Review, then
  Send); the line about what is left open comes with the first answer or with Review. It never
  lies over what the person is answering: a choice, Change, Skip or a box that would end under it
  is moved clear, and whatever the page scrolls to by itself stops above it.
  **One Send** gives everything to the agent.
- **What happens next, by itself**: a short timeline at the end.
- The draft is kept on the device, so a reload finds it. Once sent, that version shows what was
  sent and takes no more; a newer version starts from it, any answer can change, and the agent is
  told what each changed answer was before. An earlier version says "Answers go from the newest
  version", with its controls off and a way to open the newest.

## Publishing one

The skill's JSON, with pictures inlined. Publish it as a Workspace item ([workspace-items.md](workspace-items.md))
with `x-ws-kind: briefing` and `Content-Type: application/json`:

```http
PUT /hub/workspace/{thread}/items/status
Authorization: Bot <the machine's hub bot credential>
Content-Type: application/json
x-ws-kind: briefing
x-ws-show: 1

{"title":"Harbour: where things stand","subtitle":"9 November 2031, 15:00 UTC.",
 "stats":[{"value":"52","label":"stalls booked since the last meeting"}],
 "callouts":[{"tone":"warn","title":"Not fixed yet","text":"Of your 28 open questions, <b>9</b> have an answer."}],
 "sections":[
  {"title":"Needs you","hint":"clear these and nothing waits on you","items":[
    {"id":"accent-picker","title":"1. Flag colour: OK to print?","badge":"proofs first",
     "text":["One row of round flags, then a blank one for your own."],
     "choices":[{"label":"Looks right, print it","primary":true},{"label":"I want changes"}],
     "pairs":[[{"src":"data:image/jpeg;base64,…","caption":"Before"},{"src":"data:image/jpeg;base64,…","caption":"After"}]]},
    {"id":"drawers","title":"2. Which notice boards do you read?","multi":["Search results","Threads","Inbox"],"free":true}]},
  {"title":"Fixed and live","items":[{"id":"send","title":"Bakery sign back in its old colour","badge":"up on the wall","tone":"ok"}]}],
 "timeline":[{"when":"21:00 UTC","what":"All lamps go on"}]}
```

The hub checks it and keeps the page that draws it (an item of kind `html`, titled from `title`
unless `x-ws-title` says otherwise). One that does not validate is refused with 400 and the
reason, and nothing is kept. Publishing the same id again is its next version. Hubs that take
this list `workspace-briefing` in `features` of `/client/state`; an older hub answers 400
"x-ws-kind must be one of html, doc, site". Kimaki's `kimaki_workspace` publishes a Briefing `.json`
this way and inlines pictures named by `path`.

A page of its own can hold a Briefing too, with the kit's v3 ([web/workspace-kit/README.md](../web/workspace-kit/README.md);
v2 draws it as it first was, tiles first):

```html
<link rel="stylesheet" href="/kit/v3/kit.css">
<script type="module" src="/kit/v3/kit.js"></script>
…
<script type="application/json" data-vk-briefing>{"title":"…","sections":[…]}</script>
```

### Fields

The skill's spec, field for field. Unknown fields are refused, so a typo shows.

| Field | Meaning | Caps |
|---|---|---|
| `id` | The Briefing's own id (default `briefing`): drafts and sent answers follow it across versions. | 32 |
| `title`, `subtitle` | The heading and the line under it. | 200, 600 |
| `send` | The Send button's label (default "Send all answers"). | 40 |
| `stats` | `{value, label, note?}` tiles. They wrap inside the tile. A figure that is part of a whole ("310 of 1,240") says in `note` what the rest is. | 8 |
| `callouts` | `{tone, title, text}`; tone `ok` `warn` `bad` `info` `accent` (default `warn`). | 4 |
| `sections` | `{title, hint?, submit_here?, items}`. The answers bar follows the one with `submit_here`, else the first that asks. | 12, 100 items in all |
| `items[].id`, `title` | A stable id (answers are keyed by it); the title, numbered by the author in Needs you. | 32, 200 |
| `items[].badge`, `tone` | Its state in two or three words; tone as a callout's (default `accent`). | 40 |
| `items[].text`, `bullets` | Paragraphs and bullets. `<b>`, `<i>` and `<code>` are drawn; every other tag is text. | 12 of 2000, 20 of 600 |
| `items[].choices` | `{label, primary?}`: one may be picked; `primary` is the go option, green. A few words each: a choice is one line, which holds about 40 letters on a phone and ends in dots past that. | 12 |
| `items[].multi` | Labels of boxes to tick, any number. | 24 |
| `items[].free`, `free_hint` | A written answer, with its placeholder (default "Anything to add?"). | 120 |
| `items[].pairs`, `pictures` | `[[before, after]]` and single pictures: `{src, caption?, width?}`, `src` a PNG, JPEG, GIF or WebP `data:` URL (pages have no network). `path` is for a producer to inline before publishing. | 4 pairs, 8 pictures, 8 MiB each |
| `timeline` | `{when, what}` rows for "What happens next, by itself". | 20 |

## What the agent gets

The Send goes to the agent that published the page as one turn, the same as a `briefing.py` page
gives, after a line per item for the person:

```text
Answers to Harbour: where things stand (2 answered, 1 skipped, 1 left open)
1. Flag colour: OK to print?: Looks right, print it (changed from: I want changes)
2. Which notice boards do you read?: Search results, Inbox | and Activity
4. Boats and ferries on the new timetable?: skipped
Left open: 3. Try the new gangway yourself

Workspace status: answers {"answers":[{"id":"accent-picker","title":"1. Flag colour: OK to print?","state":"answered","answer":"Looks right, print it"},…]}
```

`answers` lists every item that asks, in page order: `{id, title, state, answer}` with `state`
`answered`, `skipped` or `open`, and `answer` the choice, the ticked boxes (joined by ", ") and the
words, joined by " | ", or null. That is the skill's shape, so an agent reads a built-in Briefing
and a `briefing.py` page the same way (`briefing.py` sends the list as a JSON string; here it is
the list).

On the wire it is a page action ([workspace-items.md](workspace-items.md#a-page-asks-its-agent))
named `briefing`, with `data` `{briefing, picks, answers, text}`: `picks` are what the page keeps
(item id to `{choice?, ticked?, text?}` or `{skip: true}`), `answers` and `text` as above. The app
checks the picks against the page's Briefing before sending (`checkPicks`). The hub keeps each
acknowledged Send, one per version and Briefing (a second from the same version is refused with
409), and lists them in the item's `answers` for every device; a Send the agent did not acknowledge
is not kept and can be sent again.

## Where it cannot be drawn

`briefingPlain` gives the Briefing as text (tiles, callouts, sections, what each item asks, the
timeline), for Discord; a bot offers the asks there with its own selects and buttons and sends the
same turn. Answered there, the item's machine tells the hub, so the page shows them as sent and offers
no second Send; nothing goes to the agent again:

```
PUT /hub/workspace/{thread}/items/{item}/answers   (machine credential)
{ "v": 2, "briefing": "briefing", "picks": {...}, "answers": [...], "text": "...", "user_id": "..." }
```

`v` is the newest version, the body is what the page's Send carries plus who answered. It is kept
once per version: a repeat, or one while the page's Send is on its way, is 409.

## One model

`src/briefing.ts` is the only place the rules live: what a Briefing may hold (`checkBriefing`),
which picks fit (`checkPicks`, `carryPicks`), what the agent gets (`answersOf`, `answersText`,
`answersPrompt`) and the words elsewhere (`briefingPlain`, `briefingPage`). The hub and the app
import it; the kit serves it as `web/workspace-kit/v3/briefing.js`, the same file with its types
taken out (`node scripts/kit-briefing.mjs` writes it; `tests/briefing.test.ts` fails while they
differ; earlier kit versions keep the copy they were served with); Kimaki copies it.

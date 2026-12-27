# Several things compared

When a person has to choose between a few things (flats, hotels, phones), an agent writes one small `.json` and
publishes it to the Workspace like any file. Kimaki makes the page (`src/workspace-compare.ts` there), the kit draws it
(`web/workspace-kit/v3/compare.js`), and the hub keeps it as any other page.

```json
{"title": "Three flats in Lyon", "note": "Rent with heating in it.",
 "facts": [{"name": "A month", "best": "low"}, {"name": "Metro", "best": "low"}, "Pets"],
 "things": [
  {"name": "Rue Garibaldi", "pick": true,
   "facts": {"A month": "€1,150", "Metro": "3 min, line B", "Pets": "Yes"},
   "good": "Best for the price.", "bad": "The kitchen is old.",
   "pictures": {"Living room": "adverts/1.jpg", "Kitchen": ["adverts/3.jpg", "https://…/4.jpg"]},
   "place": "12 Rue Garibaldi, 69003 Lyon", "at": [45.7601, 4.8532],
   "links": [{"label": "Advert", "url": "https://…"}]}]}
```

- `things`: 2 to 8, each with a `name`; everything else may be left out. A `.json` with such a list is read this way; published
  as kind `doc` it stays a document.
- `facts` (top): their order. The first four are shown at one look on a phone. `best` marks the lowest (`low`) or highest
  (`high`) number, where each value begins with its number and all have the same unit; otherwise none is marked. A fact that is the same for all steps back; one that is missing reads "Not said".
- `pictures`: under what they show, or a list, or a folder; files the agent may publish, or `https`. At most 12 of each, made
  smaller on the agent's machine, the more so the more there are: a page stays under 25 MB. After a minute it goes out with what has
  come. What could not be had is left out, and the agent reads which in the answer (`note`). Pictures from the web are kept on
  that machine (200 MB at most), so a page that is made anew while the network is away keeps those it had.
- `place` makes a Google Maps button. `at` (north, east) on two or more makes a still picture of the area: Kimaki fetches a few
  tiles from OpenStreetMap (named as Vocorum, credit on the picture, kept a month). So OpenStreetMap learns
  which area was asked for, from the agent's machine and never from the person's device. Without a network there is none.
- "Ask" puts the thing's name in the message box; nothing on the page answers by itself.

Narrow, the page has all of them at one look, any two side by side, then each in full. From 760 px it has a column for each.
On Discord the same file is one message: each with its first facts, what speaks for it and against, and its first picture.
The page is sent with `x-ws-kind: compare`, which the hub keeps as `html`. A hub from before this knows no such kind and refuses, and the agent is told to write a page of its own or to say it in the chat.

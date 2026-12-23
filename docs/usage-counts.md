# Usage counts

The hub's owner can let the hub count how much of the app he uses: which pages, panels and
settings, on what width of window, added up by day. It is **off until he switches it on**, stays on
the hub, and is never sent anywhere else.

- **Where:** Machines, Usage, Usage page. **Limits** shows the plans and keys the agents work
  through ([Plans and keys](plan-usage.md)) and needs no counting. **Activity** shows the counts and
  holds the one switch, "Count what I use", and "Clear usage data".
- **Who:** only the hub's owner is counted, and only he can read it. Anyone else's app watches
  nothing and asks nothing, and the routes answer them 404, as for a path that does not exist.
- **What is kept:** a row is a day, a kind of device (`phone`, `tablet`, `desktop`), a width of
  window in one of six steps, a surface, an action and a count. Surfaces and actions come from one
  fixed list (`src/usage/allow.ts`), and the hub drops whatever is not on it. Time on a page is kept
  in seconds per day, apart for a window being worked in and one that is only visible.
- **What is never kept:** text, names, which conversation, any id, and any time finer than the day.
- **Until it is on:** there is no file, and nothing is posted. The app asks the hub first, as it
  starts; what it has seen until the answer comes is held in memory, and dropped when that is no.
- **Where it is kept:** `<hub data>/usage.db`, readable by the hub's user only, a year at most.
  Switching it off keeps what was counted; Clear deletes it. A backup of the hub holds the file.

## Routes (the owner only)

- `GET /client/x/usage/state`: `{on, since}`, `since` the day counting started or null.
- `PUT /client/x/usage/state {on}`: the switch. The owner's open pages follow at once (`USAGE_STATE`).
- `POST /client/x/usage/counts {device, rows: [{s, a, v, n}]}`: what a page has counted since its last
  post, at most once a minute. Refused with 403 while it is off.
- `DELETE /client/x/usage/counts`: every count goes, and counting starts again from today if it is on.
- `GET /client/x/usage/report?days=7|14|30`: the sums the page shows.

## An extension's own surfaces

A built-in extension gives its surfaces as `counts` in both its halves (`src/extensions.ts`,
`web/src/extensions.tsx`): a name for the page and the actions each may carry.

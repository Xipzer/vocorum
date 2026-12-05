# Plans and keys

How much of each limit an agent's login or API key has used, as its provider last said. The
machines hold the logins; their hub bots report what they read, and the hub never sees a token.
`GET /client/state` lists `plan-usage` in `features` on a hub that has this.

## Reporting (a machine's hub bot)

```http
PUT /hub/usage/plans
Authorization: Bot <the machine's hub bot credential>

{"accounts": [{
  "id": "claude:someone@example.com", "provider": "Claude", "kind": "plan", "name": "Max",
  "hint": "someone@example.com", "status": "ok",
  "limits": [{"id": "5h", "label": "5-hour limit", "used": 42, "window": 18000000, "resets_at": 1800000000000}],
  "threads": [{"id": "123", "working": true}], "read_at": 1800000000000
}]}
```

Everything the machine runs on now: a report replaces the machine's last one. Per account:

- `id`: stable, the same on every machine that uses the account, never the secret (a long unbroken
  run of characters is refused). `kind`: `plan` (a signed-in login) or `key` (an API key).
- `name`: the plan's name or the key's label. `hint`: a masked key or the login, optional.
- `account`: the login's email, optional. Machines that name the same account (same provider and
  kind) are one line for the owner, whatever their ids. `active`: sessions run on it now.
- `status`: `ok`, `limited` (refused for a limit), `credit` (out of credit), `login` (needs a new
  sign-in) or `unreachable` (the provider's token service does not answer), with `since` and `until`
  (ms; `until: null` when the provider did not say) and `limited_by: {limit?, model?}` (the limit's
  name, and the one model when the refusal is not the whole account's).
- `limits`: each `{label, used}` with `used` a percent (0 to 100), or a count with `limit` and
  `unit` ("requests", "tokens"); `window` (ms) and `resets_at` when known; `id` optional.
- `spend: {today, month}`, `balance: {amount, unit?}` (credit a provider reports for a login; no
  provider gives an API key's balance), `extra: {enabled, used?, limit?}` (paid use beyond the plan),
  `last_limited: {at, ms? | until?, limit?, model?}`, `threads` (thread ids, or `{id, working?}`),
  `read_at`: all optional. Leave out what
  cannot be read.

Every shown text is one line and passes the hub's secret scanner: a key sent by mistake shows
masked, never whole.

## Reading (the hub's owner)

`GET /client/usage/plans` answers `{accounts}`: one line per account, with `machines` (every machine
that reported it), the numbers of the machine that read them last, and `threads` as `{id, name,
working}` for threads the hub has. A refusal one machine met stands for the account until that
machine reports again or its `until` has passed (not every machine tracks refusals); `active` is
true when any machine runs sessions on it. Other people get 403. `USAGE_PLANS` is sent to the owner's
devices when a machine reports. Reports are kept over a hub restart; a machine whose bot was removed
no longer counts.

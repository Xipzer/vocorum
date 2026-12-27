# Asks for known holes in what PARTS.txt lists, by names and versions only: osv.dev for all of it, and the makers' own notices for
# what meets a stranger's bytes first, as osv.dev does not have all of those. Says too when iroh or noq has a newer version, for a
# hole may be cured there before anybody writes about it. Ends with an error if a hole is known, and if a source does not answer.
import json, re, urllib.request
def get(u, d=None): return json.load(urllib.request.urlopen(urllib.request.Request(u, d and json.dumps(d).encode(), {'content-type': 'application/json', 'user-agent': 'vocorum-road'}), timeout=60))
num = lambda v: tuple(int(x) for x in re.findall(r'\d+', v)[:3])
def within(v, said):
    a = num(v)
    for how, b in re.findall(r'([<>=]*)\s*(\d[\w.-]*)', said):
        b = (num(b) + (0, 0))[:3]
        if not {'<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b, '=': a == b, '': a == b}[how]: return False
    return True
# What a part was made from, under its old name: its versions say nothing here, so each notice is read against our source by hand, and
# LOOKED.txt says which were.
FROM = {'noq-proto': 'quinn-rs/quinn'}
MAKERS = ['n0-computer/iroh', 'n0-computer/noq', 'Gelbpunkt/tokio-websockets', 'najamelan/ws_stream_wasm']

parts = [l.split()[:2] for l in open('PARTS.txt').read().split('\n\n')[1].splitlines()]
bad = []
found = get('https://api.osv.dev/v1/querybatch', {'queries': [{'package': {'name': n, 'ecosystem': 'crates.io'}, 'version': v} for n, v in parts]})['results']
for (n, v), r in zip(parts, found):
    for u in r.get('vulns', []): bad.append((n, v, u['id'], get(f'https://api.osv.dev/v1/vulns/{u["id"]}').get('summary', '')))
have = dict(map(tuple, parts))
for repo in MAKERS:
    for a in get(f'https://api.github.com/repos/{repo}/security-advisories?per_page=100'):
        for p in a['vulnerabilities']:
            n, said = p['package']['name'], p['vulnerable_version_range'] or ''
            if n in have and (not said or within(have[n], said)) and not (p['patched_versions'] and all(num(have[n]) >= num(x) for x in p['patched_versions'].split(','))): bad.append((n, have[n], a['ghsa_id'], f"{a['severity']}, cured in {p['patched_versions']}: {a['summary']}"))
looked = open('LOOKED.txt').read()
if f'noq {have["noq"]}\n' not in looked: bad.append(('noq', have['noq'], '', 'LOOKED.txt is of another version: read all of them anew'))
for n, repo in FROM.items():
    if n in have: bad += [(n, have[n], a['ghsa_id'], f"nobody has read this one of {repo} yet: {a['summary']}") for a in get(f'https://api.github.com/repos/{repo}/security-advisories?per_page=100') if a['ghsa_id'] not in looked]
for b in bad: print(*b)
for n in ('iroh', 'noq'):
    new = get(f'https://crates.io/api/v1/crates/{n}')['crate']['max_stable_version']
    print(n, have[n], 'is the newest' if new == have[n] else f'has a newer one, {new}: read what it cures')
print(len(parts), 'parts asked for,', len(bad), 'to act on')
raise SystemExit(1 if bad else 0)

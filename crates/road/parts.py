# Writes down what is in road.wasm: PARTS.txt (name, version, licence, the checksum crates.io gives) and LICENSES.txt.
# Where a part may be used under Apache-2.0 it is, so one text stands for all of those; the others stand with their own, and so does
# what a part took from somebody else (iroh from Tailscale).
#   CARGO_HOME=got/cargo python3 parts.py      after fetch.sh, without a network
import glob, json, os, re, subprocess

lock = {(re.search(r'name = "(.*)"', b)[1], re.search(r'version = "(.*)"', b)[1]): (re.search(r'checksum = "(.*)"', b) or [0, ''])[1] for b in open('Cargo.lock').read().split('[[package]]')[1:]}
tree = subprocess.run('cargo tree --locked --offline --target wasm32-unknown-unknown -e normal,no-proc-macro --prefix none --format {p}', shell=True, check=True, capture_output=True, text=True).stdout
inside = sorted({(l.split()[0], l.split()[1][1:]) for l in tree.splitlines() if l and not l.startswith('vocorum-road ')})
about = {(p['name'], p['version']): p for p in json.loads(subprocess.run('cargo metadata --locked --offline --format-version 1 --filter-platform wasm32-unknown-unknown', shell=True, check=True, capture_output=True, text=True).stdout)['packages']}
apache = lambda l: 'Apache-2.0' in re.split(r' OR |/', l) or l == 'Apache-2.0'
rows, texts, missing = [], {}, []
full = None
for k in inside:
    p = about[k]; where = os.path.dirname(p['manifest_path']); l = p['license'] or p['license_file']
    rows.append(f'{k[0]} {k[1]}  {l}  {lock[k]}')
    files = [f for f in sorted(glob.glob(where + '/**/*', recursive=True)) if re.match(r'(licen[cs]e|copying|copyright|unlicense|notice)', os.path.basename(f), re.I) and not f.endswith('.rs') and os.path.isfile(f) and os.path.getsize(f) > 40]
    if apache(l):
        for f in files:
            t = open(f).read()
            if full is None and 'Apache License' in t and 'END OF TERMS AND CONDITIONS' in t: full = t.strip()
        # One of the other licences on offer needs no text; anything else beside them does.
        offered = [w.upper() for w in re.findall(r'[A-Za-z]+', l)] + ['BOOST' if 'BSL' in l else 'MIT']
        files = [f for f in files if not re.search('|'.join(offered + ['APACHE']), os.path.basename(f).upper()) and not re.search(r'Apache License\s+Version 2.0, January|Permission is hereby granted, free', open(f).read())]
    elif not files: missing.append((k, l, p['authors'], p['repository']))
    for f in files:
        t = open(f).read().strip(); texts.setdefault(re.sub(r'\s+', ' ', t), (t, []))[1].append(' '.join(k))
open('PARTS.txt', 'w').write('What is in road.wasm: name, version, licence, checksum on crates.io. Made by parts.py.\nBeside these: the standard library of Rust and the glue of wasm-bindgen, both MIT OR Apache-2.0.\n\n' + '\n'.join(rows) + '\n')
out = ['Licences of what is in road.wasm and its glue. The list of it is PARTS.txt. Made by parts.py.']
out += ['================ Apache-2.0, for each part of PARTS.txt that offers it, the standard library of Rust and wasm-bindgen ================\n' + full]
out += [f'================ {", ".join(sorted(set(who)))} ================\n{t}' for t, who in texts.values()]
open('LICENSES.txt', 'w').write('\n\n'.join(out) + '\n')
print(len(rows), 'parts;', len(texts), 'texts of their own; without a text:', missing)

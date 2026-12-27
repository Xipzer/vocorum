# The road between two Vocorums

iroh as WebAssembly, for `src/road`: what two Vocorums talk over whose owners have connected.

`src/lib.rs` is all of our own code. `PARTS.txt` names everything that comes along, `LICENSES.txt` has the licences, `SUMS.txt` the sums
of what is built. `road.mjs` and `road-glue.mjs` lie in `src/road`; `road.wasm` lies beside each release, named by its sum.

## The same bytes, made by you

On Linux x86_64 with rustup, curl and python3, about 1 GB of room:

```sh
./fetch.sh                # fetches by the checksums in Cargo.lock, runs nothing of it, and asks for known holes (holes.py)
mkdir /tmp/road && ./build.sh /tmp/road      # builds without a network and without your home folder in sight
sums=$PWD/SUMS.txt; cd /tmp/road && sha256sum -c "$sums"
```

## Holes

`holes.py` asks osv.dev for every part, and the makers of iroh and noq themselves, whose notices are not all in there. What they took
from quinn is read by hand (`LOOKED.txt`). It ends with an error when something is known, and when somebody does not answer. That it is
quiet says what these know on that day, no more. The maintainers run it every day once a Vocorum with this file is out; something found
is theirs to cure. You can run it too: `python3 holes.py`.

## A new version

Only for a hole, or when the relay asks for it: each one stays in the history of this repository. Then all of this anew: `holes.py` is
quiet, two builds in two folders give the same bytes, `PARTS.txt` and `LICENSES.txt` are made again and read, no path or name
of the computer that built it is in the file, `SUMS.txt` has the new sums, and `ROAD_SUM` in `src/road-fetch.ts` is the new one, and the tests of the road are green over it.

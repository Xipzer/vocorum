# The hub as a device of its own in Tailscale

For a computer that has no Tailscale: the hub joins its owner's network by itself, so that a phone reaches it. Nothing is installed on the
computer, and nobody needs its administrator. Built on `tsnet`, Tailscale's own library (BSD-3-Clause).

`main.go` is all of our own code. The hub starts it (`src/own-way.ts`), tells it on stdin what to do, and it ends with the hub. What comes to
the hub's ports there goes to a door that only the two know (`src/own-door.ts`), after one line that says whose device it is.
The hub ends the encryption of its pages itself; this program sees none of them.

`LEFT-OUT.txt` names the parts of the library that are not built in: no Funnel, no SSH, no exit node, no routes, no file taking, no log server.
`SUMS.txt` has the sums of what is built, and `build.sh` writes the licenses of every part to `NOTICES.txt`, which lies beside the program where it is
downloaded.

## The same bytes, made by you

On Linux with Go 1.27.4:

```sh
./build.sh /tmp/way && (cd /tmp/way && sha256sum -c "$OLDPWD/SUMS.txt")
```

## Its test

It needs a network of its own, and nothing outside it:

```sh
unshare -rn sh -c 'ip link set lo up; ip link add d0 type dummy; ip addr add 192.0.2.1/24 dev d0; ip link set d0 up; ip route add default via 192.0.2.2; go test .'
```

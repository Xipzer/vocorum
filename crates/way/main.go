// The hub as a device of its own in the person's Tailscale network: nothing to install on the computer, and no rights of an administrator.
// The hub starts it, tells it on stdin what to do, one JSON per line, and hears on stdout how it stands. It ends when stdin does.
// What comes in goes to the hub's inner door and nowhere else, after one line that says who it is.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"strconv"
	"sync"
	"time"

	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

type start struct {
	Dir     string `json:"dir"`
	Door    string `json:"door"`
	Secret  string `json:"secret"`
	Host    string `json:"host"`
	Control string `json:"control"` // empty: Tailscale's own
}

type order struct {
	Do   string `json:"do"`
	Port int    `json:"port"`
	Name string `json:"name"`
}

// How many may wait at once until the hub has taken them.
const waiting = 64

var out sync.Mutex

func say(v map[string]any) {
	out.Lock()
	defer out.Unlock()
	json.NewEncoder(os.Stdout).Encode(v)
}
func fail(at string, err error) { say(map[string]any{"is": "failed", "at": at, "why": err.Error()}) }

func main() {
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(nil, 1<<16)
	var o start
	if !in.Scan() || json.Unmarshal(in.Bytes(), &o) != nil || o.Dir == "" || o.Door == "" || len(o.Secret) < 32 {
		os.Exit(2)
	}
	// Nothing goes to Tailscale's log server.
	envknob.SetNoLogsNoSupport()
	quiet := func(string, ...any) {}
	w := &way{o: o, s: &tsnet.Server{Dir: o.Dir, Hostname: o.Host, ControlURL: o.Control, Logf: quiet, UserLogf: quiet}, open: map[int]net.Listener{}, slots: make(chan struct{}, waiting)}
	go w.watch()
	for in.Scan() {
		var c order
		if json.Unmarshal(in.Bytes(), &c) == nil {
			w.do(c)
		}
	}
	// The hub is gone, or wants it gone: nothing here is worth waiting for, what is kept is written when it changes.
	os.Exit(0)
}

type way struct {
	o     start
	s     *tsnet.Server
	mu    sync.Mutex
	open  map[int]net.Listener
	slots chan struct{}
	once  sync.Once
}

func (w *way) do(c order) {
	lc, err := w.s.LocalClient()
	if err != nil {
		fail(c.Do, err)
		return
	}
	ctx := context.Background()
	switch c.Do {
	case "listen":
		w.listen(c.Port)
	case "close":
		w.mu.Lock()
		if l := w.open[c.Port]; l != nil {
			l.Close()
			delete(w.open, c.Port)
		}
		w.mu.Unlock()
	case "sign-in":
		if err := lc.StartLoginInteractive(ctx); err != nil {
			fail(c.Do, err)
		}
	case "cert":
		go func() {
			ctx, stop := context.WithTimeout(ctx, 90*time.Second)
			defer stop()
			cert, key, err := lc.CertPairWithValidity(ctx, c.Name, 30*24*time.Hour)
			if err != nil {
				fail(c.Do, err)
				return
			}
			say(map[string]any{"is": "cert", "name": c.Name, "cert": string(cert), "key": string(key)})
		}()
	}
}

// How it stands, told at every change and at least once a minute.
func (w *way) watch() {
	lc, err := w.s.LocalClient()
	if err != nil {
		fail("start", err)
		os.Exit(1)
	}
	ctx := context.Background()
	bus, err := lc.WatchIPNBus(ctx, ipn.NotifyInitialState|ipn.NotifyPeerChanges)
	if err != nil {
		fail("start", err)
		os.Exit(1)
	}
	go func() {
		for range time.Tick(time.Minute) {
			w.tell()
		}
	}()
	for {
		n, err := bus.Next()
		if err != nil {
			fail("watch", err)
			os.Exit(1)
		}
		if n.BrowseToURL != nil && *n.BrowseToURL != "" {
			say(map[string]any{"is": "sign-in", "url": *n.BrowseToURL})
		}
		if n.State != nil || n.SelfChange != nil || n.PeersChanged != nil || n.PeersRemoved != nil {
			w.tell()
		}
	}
}

func (w *way) tell() {
	lc, _ := w.s.LocalClient()
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	st, err := lc.Status(ctx)
	if err != nil {
		return
	}
	m := map[string]any{"is": "state", "state": st.BackendState, "certs": st.CertDomains}
	if st.Self != nil {
		m["name"], m["expires"] = st.Self.DNSName, st.Self.KeyExpiry
		if u, ok := st.User[st.Self.UserID]; ok {
			m["login"] = u.LoginName
		}
		phones := []string{}
		for _, p := range st.Peer {
			if p.UserID == st.Self.UserID && !p.IsTagged() && (p.OS == "iOS" || p.OS == "android") {
				phones = append(phones, p.DNSName)
			}
		}
		m["phones"] = phones
	}
	ips := []string{}
	for _, ip := range st.TailscaleIPs {
		ips = append(ips, ip.String())
	}
	m["ips"] = ips
	say(m)
	if st.BackendState == "Running" && len(st.Peer) > 0 {
		w.once.Do(func() { w.greet(st) })
	}
}

// A device that was connected before a restart still writes to the one that is gone, and only looks for the new one after five seconds
// or more. Spoken to first, it goes on at once.
func (w *way) greet(st *ipnstate.Status) {
	lc, _ := w.s.LocalClient()
	left := 100
	for _, p := range st.Peer {
		if left == 0 || len(p.TailscaleIPs) == 0 {
			continue
		}
		left--
		go func() {
			ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			lc.Ping(ctx, p.TailscaleIPs[0], tailcfg.PingTSMP)
		}()
	}
}

func (w *way) listen(port int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.open[port] != nil {
		say(map[string]any{"is": "listening", "port": port})
		return
	}
	l, err := w.s.Listen("tcp", net.JoinHostPort("", strconv.Itoa(port)))
	if err != nil {
		say(map[string]any{"is": "shut", "port": port, "why": err.Error()})
		return
	}
	w.open[port] = l
	say(map[string]any{"is": "listening", "port": port})
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			select {
			case w.slots <- struct{}{}:
				go w.pass(c, port)
			default:
				c.Close()
			}
		}
	}()
}

type hello struct {
	Secret string `json:"secret"`
	Port   int    `json:"port"`
	From   string `json:"from"`
	To     string `json:"to"`
	Login  string `json:"login"` // empty: Tailscale did not say
}

func (w *way) pass(c net.Conn, port int) {
	defer c.Close()
	d := w.knock(c, port)
	<-w.slots
	if d == nil {
		return
	}
	join(c, d)
}

// How long a device may still write after the hub has closed. One that sleeps never closes its side.
var last = time.Minute

func join(c, d net.Conn) {
	defer c.Close()
	defer d.Close()
	done := make(chan struct{})
	go func() {
		io.Copy(d, c)
		if h, ok := d.(interface{ CloseWrite() error }); ok {
			h.CloseWrite()
		}
		close(done)
	}()
	io.Copy(c, d)
	if h, ok := c.(interface{ CloseWrite() error }); ok {
		h.CloseWrite()
	}
	c.SetReadDeadline(time.Now().Add(last))
	<-done
}

// The hub's door, after it has taken this one; nil: it did not.
func (w *way) knock(c net.Conn, port int) net.Conn {
	ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	h := hello{Secret: w.o.Secret, Port: port, From: c.RemoteAddr().String(), To: c.LocalAddr().String()}
	// Asked until there is a name. Handed on without one, a phone would hear "try again" for as long as it keeps this connection; closed,
	// it comes anew by itself.
	for h.Login = w.whose(ctx, h.From); h.Login == ""; h.Login = w.whose(ctx, h.From) {
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(250 * time.Millisecond):
		}
	}
	d, err := dial(ctx, w.o.Door)
	if err != nil {
		return nil
	}
	b, _ := json.Marshal(h)
	d.SetDeadline(time.Now().Add(5 * time.Second))
	one := make([]byte, 1)
	if _, err := d.Write(append(b, '\n')); err != nil {
		d.Close()
		return nil
	}
	if _, err := io.ReadFull(d, one); err != nil || one[0] != '+' {
		d.Close()
		return nil
	}
	d.SetDeadline(time.Time{})
	return d
}

func (w *way) whose(ctx context.Context, from string) string {
	lc, err := w.s.LocalClient()
	if err != nil {
		return ""
	}
	who, err := lc.WhoIs(ctx, from)
	if err != nil {
		return ""
	}
	if who.Node != nil && who.Node.IsTagged() {
		return "tagged-devices"
	}
	if who.UserProfile == nil {
		return ""
	}
	return who.UserProfile.LoginName
}

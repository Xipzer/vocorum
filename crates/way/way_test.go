package main

// In a network of its own, against a made-up Tailscale: `unshare -rn`, `lo` up, and a card with an address, or the library waits for ever.

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tailscale.com/net/netns"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

type world struct {
	t       *testing.T
	control *testcontrol.Server
	bin     string
}

type running struct {
	in   io.WriteCloser
	said chan map[string]any
	cmd  *exec.Cmd
}

func (w *world) run(o start) *running {
	c := exec.Command(w.bin)
	in, _ := c.StdinPipe()
	out, _ := c.StdoutPipe()
	if err := c.Start(); err != nil {
		w.t.Fatal(err)
	}
	r := &running{in: in, said: make(chan map[string]any, 1000), cmd: c}
	go func() {
		for s := bufio.NewScanner(out); s.Scan(); {
			var m map[string]any
			json.Unmarshal(s.Bytes(), &m)
			r.said <- m
		}
		close(r.said)
	}()
	r.tell(o)
	w.t.Cleanup(func() { in.Close(); c.Process.Kill(); c.Wait() })
	return r
}

func (r *running) tell(v any) { b, _ := json.Marshal(v); r.in.Write(append(b, '\n')) }

func (r *running) until(t *testing.T, ok func(map[string]any) bool) map[string]any {
	t.Helper()
	for end := time.After(30 * time.Second); ; {
		select {
		case m, open := <-r.said:
			if !open {
				t.Fatal("it ended")
			}
			if ok(m) {
				return m
			}
		case <-end:
			t.Fatal("not in time")
		}
	}
}

func leftOut(t *testing.T) string {
	b, err := os.ReadFile("LEFT-OUT.txt")
	if err != nil {
		t.Fatal(err)
	}
	return "ts_omit_" + strings.Join(strings.Fields(string(b)), ",ts_omit_")
}

func on(m map[string]any) bool { return m["state"] == "Running" && len(m["ips"].([]any)) > 0 }

func TestWay(t *testing.T) {
	netns.SetEnabled(false)
	dir := t.TempDir()
	w := &world{t: t, bin: filepath.Join(dir, "way")}
	if b, err := exec.Command("go", "build", "-tags", leftOut(t), "-o", w.bin, ".").CombinedOutput(); err != nil {
		t.Fatal(string(b))
	}
	w.control = &testcontrol.Server{DERPMap: integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"), RequireAuth: true, MagicDNSDomain: "tail1.ts.net", AllNodesSameUser: true, Logf: logger.Discard}
	w.control.HTTPTestServer = httptest.NewUnstartedServer(w.control)
	w.control.HTTPTestServer.Start()
	key := make([]byte, 32)
	rand.Read(key)
	door := filepath.Join(dir, "door")
	l, err := net.Listen("unix", door)
	if err != nil {
		t.Fatal(err)
	}
	came, take := make(chan hello, 10), true
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				b := bufio.NewReader(c)
				line, _ := b.ReadBytes('\n')
				var h hello
				json.Unmarshal(line, &h)
				came <- h
				if !take {
					return
				}
				c.Write([]byte("+"))
				io.Copy(c, b)
			}()
		}
	}()
	o := start{Dir: filepath.Join(dir, "state"), Door: door, Secret: hex.EncodeToString(key), Host: "vocorum", Control: w.control.HTTPTestServer.URL}
	r := w.run(o)
	r.until(t, func(m map[string]any) bool { return m["state"] == "NeedsLogin" })
	r.tell(order{Do: "sign-in"})
	url := r.until(t, func(m map[string]any) bool { return m["is"] == "sign-in" })["url"].(string)
	if !w.control.CompleteAuth(url) {
		t.Fatal("not signed in")
	}
	first := r.until(t, on)
	t.Log(first)
	r.tell(order{Do: "listen", Port: 47443})
	r.until(t, func(m map[string]any) bool { return m["is"] == "listening" })

	w.control.RequireAuth = false
	phone := &tsnet.Server{Dir: filepath.Join(dir, "phone"), Hostname: "phone", ControlURL: o.Control, Logf: logger.Discard, UserLogf: logger.Discard}
	defer phone.Close()
	st, err := phone.Up(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ip := first["ips"].([]any)[0].(string)
	call := func(port string) (net.Conn, error) {
		ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		return phone.Dial(ctx, "tcp", net.JoinHostPort(ip, port))
	}
	c, err := call("47443")
	if err != nil {
		t.Fatal(err)
	}
	c.Write([]byte("hello"))
	b := make([]byte, 5)
	io.ReadFull(c, b)
	h := <-came
	from, _, _ := net.SplitHostPort(h.From)
	to, _, _ := net.SplitHostPort(h.To)
	if string(b) != "hello" || from != st.TailscaleIPs[0].String() || to != ip || h.Port != 47443 || h.Login != first["login"] || h.Secret != o.Secret {
		t.Fatal(string(b), h)
	}
	c.Close()

	// A port that the hub did not name.
	if c, err := call("22"); err == nil {
		c.SetDeadline(time.Now().Add(2 * time.Second))
		if n, _ := c.Read(b); n > 0 {
			t.Fatal("port 22 answers")
		}
	}
	// The hub does not take it.
	take = false
	if c, err := call("47443"); err == nil {
		c.SetDeadline(time.Now().Add(8 * time.Second))
		if n, _ := c.Read(b); n > 0 {
			t.Fatal("answered without the hub")
		}
	}
	<-came
	take = true

	// Its stdin ends, and it with that; the next one is the same device at the same address.
	at := time.Now()
	r.in.Close()
	r.cmd.Wait()
	ended := time.Since(at)
	at = time.Now()
	r = w.run(o)
	again := r.until(t, on)
	t.Log("ended in", ended, "back in", time.Since(at))
	if again["ips"].([]any)[0] != ip || again["name"] != first["name"] {
		t.Fatal(again)
	}
	r.tell(order{Do: "listen", Port: 47443})
	r.until(t, func(m map[string]any) bool { return m["is"] == "listening" })
	for {
		if c, err = call("47443"); err == nil {
			c.SetDeadline(time.Now().Add(5 * time.Second))
			c.Write([]byte("hello"))
			if _, err = io.ReadFull(c, b); err == nil {
				break
			}
		}
		if time.Since(at) > 60*time.Second {
			t.Fatal(err)
		}
	}
	t.Log("answers again after", time.Since(at))

	// He signs in again before it runs out: what is connected stays, and so do its name and address.
	hears := func(c net.Conn) error {
		c.SetDeadline(time.Now().Add(5 * time.Second))
		c.Write([]byte("hello"))
		_, err := io.ReadFull(c, b)
		return err
	}
	w.control.RequireAuth = true
	r.tell(order{Do: "sign-in"})
	url = r.until(t, func(m map[string]any) bool { return m["is"] == "sign-in" })["url"].(string)
	time.Sleep(3 * time.Second)
	if err := hears(c); err != nil {
		t.Fatal("cut while he signs in: ", err)
	}
	if n, err := call("47443"); err != nil || hears(n) != nil {
		t.Fatal("shut while he signs in: ", err)
	}
	if !w.control.CompleteAuth(url) {
		t.Fatal("not signed in again")
	}
	time.Sleep(3 * time.Second)
	at = time.Now()
	for hears(c) != nil {
		if time.Since(at) > 30*time.Second {
			t.Fatal("cut after he signed in again")
		}
	}
	t.Log("an open connection goes on", time.Since(at))
	for {
		if n, err := call("47443"); err == nil && hears(n) == nil {
			break
		}
		if time.Since(at) > 60*time.Second {
			t.Fatal("shut after he signed in again")
		}
	}
	t.Log("a new one", time.Since(at))
	// The hub shuts its ports at any other word.
	for {
		select {
		case m := <-r.said:
			if m["is"] == "state" && !on(m) {
				t.Fatal(m)
			}
			continue
		default:
		}
		break
	}
}

// The hub has closed; the device sleeps and never does.
func TestAsleep(t *testing.T) {
	last = 100 * time.Millisecond
	pair := func() (net.Conn, net.Conn) {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		out, err := net.Dial("tcp", l.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		in, _ := l.Accept()
		return in, out
	}
	c, device := pair()
	d, hub := pair()
	defer device.Close()
	over := make(chan struct{})
	go func() { join(c, d); close(over) }()
	hub.Write([]byte("bye"))
	hub.Close()
	b := make([]byte, 3)
	if _, err := io.ReadFull(device, b); err != nil || string(b) != "bye" {
		t.Fatal(string(b), err)
	}
	select {
	case <-over:
	case <-time.After(5 * time.Second):
		t.Fatal("still open")
	}
}

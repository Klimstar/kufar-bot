package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPairingLinks(t *testing.T) {
	good := "https://t.me/KufarTestBot?start=" + strings.Repeat("d", 32)
	if !pairLink(good) {
		t.Fatal("Telegram owner link rejected")
	}
	for _, bad := range []string{good + "&redirect=x", "file:///etc/hosts", strings.Replace(good, "t.me", "t.me.fake", 1), "https://t.me/b?start=short"} {
		if pairLink(bad) {
			t.Fatal("unexpected URL accepted")
		}
	}
}
func TestDataLocation(t *testing.T) {
	dir := dataDir("/Users/Test Name")
	if filepath.ToSlash(dir) != "/Users/Test Name/Library/Application Support/KufarAppleBot" {
		t.Fatal(dir)
	}
}
func TestHelper(t *testing.T) {
	if os.Getenv("KUFAR_FAKE_PROCESS") != "yes" {
		return
	}
	for _, v := range os.Args {
		if strings.Contains(v, "private-value") {
			os.Exit(3)
		}
	}
	if os.Getenv("BOT_TOKEN") != "" || os.Getenv("NODE_OPTIONS") != "" {
		os.Exit(4)
	}
	b := make([]byte, 64)
	n, _ := os.Stdin.Read(b)
	if string(b[:n]) != "private-value\n" {
		os.Exit(5)
	}
	os.Stdout.WriteString("log\nKUFAR:{\"event\":\"online\",\"value\":\"TestBot\"}\n")
	os.Stdin.Read(b)
	os.Exit(0)
}
func TestWorkerLifetime(t *testing.T) {
	t.Setenv("KUFAR_FAKE_PROCESS", "yes")
	t.Setenv("BOT_TOKEN", "unrelated")
	t.Setenv("NODE_OPTIONS", "ignored")
	c := newController(os.Args[0], "-test.run=^TestHelper$", t.TempDir())
	if err := c.start("pair", "private-value"); err != nil {
		t.Fatal(err)
	}
	if c.start("run", "") == nil {
		t.Fatal("duplicate main worker")
	}
	if c.start("login", "") == nil {
		t.Fatal("login race")
	}
	timeout := time.After(5 * time.Second)
	for {
		select {
		case e := <-c.events:
			e = c.receive(e)
			if e.event == "online" {
				c.stop("pair")
			}
			if e.event == "exit" {
				if e.value != "" || !e.stopping {
					t.Fatal(e)
				}
				return
			}
		case <-timeout:
			t.Fatal("launcher did not close the helper pipe")
		}
	}
}
func TestRealBridgeOffline(t *testing.T) {
	node := os.Getenv("KUFAR_TEST_NODE")
	if node == "" {
		t.Skip("optional host Node.js integration")
	}
	worker, err := filepath.Abs("../../../mac-worker.js")
	if err != nil {
		t.Fatal(err)
	}
	c := newController(node, worker, t.TempDir())
	for _, mode := range []string{"status", "run", "pair", "login", "browse"} {
		if err := c.start(mode, "invalid-token"); err != nil {
			t.Fatal(err)
		}
		want := "error"
		if mode == "status" {
			want = "unpaired"
		}
		select {
		case e := <-c.events:
			if e.event != want || strings.Contains(e.value, "invalid-token") {
				t.Fatal(mode, e.event)
			}
		case <-time.After(5 * time.Second):
			c.stop(mode)
			t.Fatal(mode, "missing status")
		}
		select {
		case e := <-c.events:
			if c.receive(e).event != "exit" || len(c.tasks) != 0 {
				t.Fatal("worker has not exited")
			}
		case <-time.After(5 * time.Second):
			c.stop(mode)
			t.Fatal(mode, "did not finish")
		}
	}
}

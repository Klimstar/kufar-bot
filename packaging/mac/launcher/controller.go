package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var linkPattern = regexp.MustCompile(`^https://t\.me/[a-zA-Z0-9_]{5,32}\?start=[a-f0-9]{32}$`)

func pairLink(value string) bool { return linkPattern.MatchString(value) }
func dataDir(home string) string {
	return filepath.Join(home, "Library", "Application Support", "KufarAppleBot")
}

type task struct {
	cmd      *exec.Cmd
	input    io.WriteCloser
	stopping bool
}
type notice struct {
	mode, event, value string
	stopping           bool
}

// All task state belongs to AppKit's main thread. Reader goroutines only enqueue events.
type controller struct {
	node, script, dir string
	tasks             map[string]*task
	events            chan notice
}

func newController(node, script, dir string) *controller {
	return &controller{node, script, dir, make(map[string]*task), make(chan notice, 64)}
}
func (c *controller) start(mode, token string) error {
	switch mode {
	case "status", "run", "login", "pair", "browse":
	default:
		return errors.New("Неизвестный режим")
	}
	for name := range c.tasks {
		if name == mode || (name != "browse" && mode != "browse") {
			return errors.New("Дождитесь завершения операции")
		}
	}
	if mode == "pair" && (len(token) > 150 || len(token) == 0 || strings.ContainsAny(token, "\n\r")) {
		return errors.New("Проверьте токен от @BotFather")
	}
	cmd := exec.Command(c.node, c.script, mode)
	cmd.Dir = c.dir
	for _, entry := range os.Environ() {
		k, _, _ := strings.Cut(entry, "=")
		if k != "BOT_TOKEN" && k != "OWNER_ID" && !strings.HasPrefix(k, "NODE_") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return err
	}
	if err = cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return errors.New("Не удалось запустить встроенный Node.js")
	}
	c.tasks[mode] = &task{cmd, in, false}
	go func() {
		scan := bufio.NewScanner(out)
		for scan.Scan() {
			text, ok := strings.CutPrefix(scan.Text(), "KUFAR:")
			if !ok {
				continue
			}
			var m struct{ Event, Value string }
			if json.Unmarshal([]byte(text), &m) == nil && m.Event != "exit" {
				c.events <- notice{mode, m.Event, m.Value, false}
			}
		}
		out.Close()
		message := ""
		if err := cmd.Wait(); err != nil {
			message = "Процесс завершился с ошибкой"
		}
		c.events <- notice{mode, "exit", message, false}
	}()
	if mode == "pair" {
		if _, err = io.WriteString(in, token+"\n"); err != nil {
			c.stop(mode)
			return errors.New("Не удалось передать токен")
		}
	}
	return nil
}
func (c *controller) stop(mode string) {
	job := c.tasks[mode]
	if job == nil || job.stopping {
		return
	}
	job.stopping = true
	job.input.Close()
	// EOF triggers the bot's graceful stop. A hung helper cannot keep running forever.
	time.AfterFunc(30*time.Second, func() { _ = job.cmd.Process.Kill() })
}
func (c *controller) receive(e notice) notice {
	if job := c.tasks[e.mode]; job != nil {
		e.stopping = job.stopping
		if e.event == "exit" {
			job.input.Close()
			delete(c.tasks, e.mode)
		}
	}
	return e
}

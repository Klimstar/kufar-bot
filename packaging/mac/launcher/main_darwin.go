// AppKit launcher. No local web server, shell scripts or command-line secrets.
package main

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"structs"
	"syscall"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

func init() { runtime.LockOSThread() }

type id = objc.ID
type point struct {
	_    structs.HostLayout
	X, Y float64
}
type size struct {
	_    structs.HostLayout
	W, H float64
}
type rect struct {
	_ structs.HostLayout
	P point
	S size
}

func frame(x, y, w, h float64) rect { return rect{P: point{X: x, Y: y}, S: size{W: w, H: h}} }

var sel = objc.RegisterName

func send(o id, s string, args ...any) id { return o.Send(sel(s), args...) }
func class(s string) id                   { return id(objc.GetClass(s)) }
func str(s string) id                     { return send(class("NSString"), "stringWithUTF8String:", s) }
func text(field id, s string)             { send(field, "setStringValue:", str(s)) }
func title(btn id, s string)              { send(btn, "setTitle:", str(s)) }
func enabled(btn id, on bool)             { send(btn, "setEnabled:", on) }
func hide(item id, hidden bool)           { send(item, "setHidden:", hidden) }
func color(name string) id                { return send(class("NSColor"), name+"Color") }

var version = "dev"
var offlineCheck = len(os.Args) == 2 && os.Args[1] == "--offline-check"
var app, window, root, delegate id
var state, detail, primary, telegram, login, browse, token, caption, foot id
var ctrl *controller
var configured, quitting bool
var link, chat string
var username = regexp.MustCompile(`^[a-zA-Z0-9_]{5,32}$`)
var failures = map[string]bool{}

func view(kind string, x, y, w, h float64) id {
	v := send(send(class(kind), "alloc"), "initWithFrame:", frame(x, y, w, h))
	send(root, "addSubview:", v)
	return v
}
func label(s string, x, y, w, h, pt, weight float64, ink string) id {
	f := send(class("NSTextField"), "wrappingLabelWithString:", str(s))
	send(f, "setFrame:", frame(x, y, w, h))
	send(f, "setFont:", send(class("NSFont"), "systemFontOfSize:weight:", pt, weight))
	send(f, "setTextColor:", color(ink))
	send(root, "addSubview:", f)
	return f
}
func button(s string, x, y, w float64) id {
	b := view("NSButton", x, y, w, 38)
	send(b, "setBezelStyle:", 1)
	send(b, "setControlSize:", 3)
	title(b, s)
	send(b, "setTarget:", delegate)
	send(b, "setAction:", sel("pressed:"))
	return b
}
func divider(y float64) { v := view("NSBox", 24, y, 456, 1); send(v, "setBoxType:", 2) }
func message(head, desc, ink string) {
	text(state, head)
	send(state, "setTextColor:", color(ink))
	text(detail, desc)
}
func openURL(url string) {
	if url == "" {
		return
	}
	target := send(class("NSURL"), "URLWithString:", str(url))
	if !objc.Send[bool](send(class("NSWorkspace"), "sharedWorkspace"), sel("openURL:"), target) {
		text(foot, "Не удалось открыть Telegram. Проверьте браузер по умолчанию.")
	}
}
func refresh() {
	busy := ctrl.tasks["status"] != nil
	run, pair, auth, web := ctrl.tasks["run"], ctrl.tasks["pair"], ctrl.tasks["login"], ctrl.tasks["browse"]
	hide(token, configured || busy)
	hide(caption, configured || busy)
	enabled(token, pair == nil && !busy)
	enabled(primary, !busy && auth == nil && !quitting && (run == nil || !run.stopping) && (pair == nil || !pair.stopping))
	enabled(login, configured && !busy && run == nil && !quitting && (auth == nil || !auth.stopping))
	enabled(browse, configured && !busy && !quitting && (web == nil || !web.stopping))
	enabled(telegram, !busy && !quitting && (link != "" || chat != "" || !configured && pair == nil))
	title(primary, "Запустить бота")
	title(telegram, "Открыть Telegram")
	if !configured {
		title(primary, "Подключить")
		title(telegram, "Открыть BotFather")
	}
	if pair != nil {
		title(primary, "Отменить")
		title(telegram, "Подтвердить в Telegram")
	}
	if run != nil {
		title(primary, "Остановить бота")
	}
	if auth != nil {
		title(login, "Закрыть окно входа")
	} else {
		title(login, "Войти в Куфар")
	}
	if web != nil {
		title(browse, "Завершить просмотр")
	} else {
		title(browse, "Открыть Куфар")
	}
}
func begin(mode, secret string) {
	if err := ctrl.start(mode, secret); err != nil {
		message("Не удалось запустить", err.Error(), "systemRed")
		return
	}
	failures[mode] = false
	switch mode {
	case "pair":
		message("Подключение…", "Проверяем токен Telegram.", "secondaryLabel")
	case "run":
		message("Запуск…", "Проверяем соединение с Telegram. Это может занять несколько секунд.", "secondaryLabel")
	case "login":
		message("Вход в Куфар", "Войдите вручную в отдельном Chrome. Затем завершите его через ⌘Q, не выходя из аккаунта.", "systemBlue")
	case "browse":
		text(foot, "Открыт отдельный профиль. Вход в нём не меняет сессию бота.")
	}
}
func pressed(_ id, _ objc.SEL, sender id) {
	if quitting {
		return
	}
	switch sender {
	case primary:
		switch {
		case ctrl.tasks["run"] != nil:
			ctrl.stop("run")
			message("Останавливаем…", "Дожидаемся завершения текущей операции.", "secondaryLabel")
		case ctrl.tasks["pair"] != nil:
			ctrl.stop("pair")
			link = ""
		case configured:
			begin("run", "")
		default:
			secret := strings.TrimSpace(objc.Send[string](send(token, "stringValue"), sel("UTF8String")))
			text(token, "")
			begin("pair", secret)
		}
	case telegram:
		if link != "" {
			openURL(link)
		} else if configured {
			openURL(chat)
		} else {
			openURL("https://t.me/BotFather")
		}
	case login:
		if ctrl.tasks["login"] != nil {
			ctrl.stop("login")
		} else {
			begin("login", "")
		}
	case browse:
		if ctrl.tasks["browse"] != nil {
			ctrl.stop("browse")
		} else {
			begin("browse", "")
		}
	}
	refresh()
}
func welcome() {
	if configured {
		message("Бот остановлен", "Telegram настроен. Запустите бота, чтобы продолжить мониторинг. Для поиска вход в Куфар не нужен.", "label")
	} else {
		message("Подключите Telegram", "Создайте бота через /newbot у @BotFather. Вставьте токен ниже, затем подтвердите привязку в Telegram.", "label")
	}
}
func handle(e notice) {
	if offlineCheck && e.mode == "status" {
		println("offline check: status", e.event, "failed:", e.value != "")
	}
	if e.event != "exit" && (quitting || e.stopping) {
		return
	}
	switch e.event {
	case "unpaired":
		configured = false
		welcome()
	case "ready":
		configured = true
		link = ""
		welcome()
	case "pairing":
		if pairLink(e.value) {
			link = e.value
			message("Подтвердите привязку", "Нажмите «Подтвердить в Telegram», затем «Старт» в личном чате бота. Ссылка действует 10 минут.", "systemBlue")
		}
	case "online":
		if username.MatchString(e.value) {
			chat = "https://t.me/" + e.value
			message("●  Бот работает", "@"+e.value+"   ·   Управляйте поисками и уведомлениями в Telegram.", "systemGreen")
		}
	case "offline":
		message("Нет связи с Telegram", "Подключаемся заново. До восстановления связи отправки приостановлены.", "systemOrange")
	case "error":
		failures[e.mode] = true
		if e.mode == "browse" {
			text(foot, e.value)
		} else {
			message("Не удалось продолжить", e.value, "systemRed")
		}
	case "exit":
		if e.mode == "pair" {
			link = ""
		}
		if failures[e.mode] {
			return
		}
		if e.mode == "browse" {
			text(foot, "Для просмотра используется отдельный профиль Chrome.")
			return
		}
		if e.value != "" && !e.stopping {
			message("Ошибка запуска", e.value+". Проверьте установку приложения.", "systemRed")
			return
		}
		if e.mode != "status" {
			welcome()
		} else if !configured {
			refresh()
			send(window, "makeFirstResponder:", token)
			if offlineCheck {
				if objc.Send[bool](window, sel("isVisible")) && objc.Send[bool](token, sel("isEnabled")) && !objc.Send[bool](token, sel("isHidden")) {
					os.Stdout.WriteString("APPKIT_OK\n")
				}
				quitting = true
			}
		}
	}
}
func poll(_ id, _ objc.SEL, _ id) {
	for {
		select {
		case e := <-ctrl.events:
			handle(ctrl.receive(e))
			refresh()
		default:
			if quitting && len(ctrl.tasks) == 0 {
				send(app, "terminate:", id(0))
			}
			return
		}
	}
}
func mayQuit(_ id, _ objc.SEL, _ id) uint64 {
	if len(ctrl.tasks) == 0 {
		return 1
	}
	quitting = true
	for mode := range ctrl.tasks {
		ctrl.stop(mode)
	}
	message("Завершаем работу…", "Приложение закроется после остановки фоновых процессов.", "secondaryLabel")
	refresh()
	return 0
}
func menu() {
	bar := send(class("NSMenu"), "new")
	group := func(name string) id {
		m := send(send(class("NSMenu"), "alloc"), "initWithTitle:", str(name))
		item := send(class("NSMenuItem"), "new")
		send(item, "setSubmenu:", m)
		send(bar, "addItem:", item)
		return m
	}
	add := func(m id, t, a, k string) { send(m, "addItemWithTitle:action:keyEquivalent:", str(t), sel(a), str(k)) }
	mainMenu := group("Kufar Apple Bot")
	add(mainMenu, "Скрыть Kufar Apple Bot", "hide:", "h")
	add(mainMenu, "Завершить Kufar Apple Bot", "terminate:", "q")
	edit := group("Правка")
	add(edit, "Вырезать", "cut:", "x")
	add(edit, "Копировать", "copy:", "c")
	add(edit, "Вставить", "paste:", "v")
	add(edit, "Выбрать всё", "selectAll:", "a")
	send(app, "setMainMenu:", bar)
}
func main() {
	syscall.Umask(0077)
	if offlineCheck {
		println("offline check: starting AppKit")
	}
	if _, err := purego.Dlopen("/System/Library/Frameworks/Cocoa.framework/Cocoa", purego.RTLD_GLOBAL|purego.RTLD_LAZY); err != nil {
		panic(err)
	}
	pool := send(class("NSAutoreleasePool"), "new")
	defer send(pool, "drain")
	app = send(class("NSApplication"), "sharedApplication")
	send(app, "setActivationPolicy:", 0)
	cl, err := objc.RegisterClass("KufarWindowDelegate", objc.GetClass("NSObject"), nil, nil, []objc.MethodDef{
		{Cmd: sel("pressed:"), Fn: pressed}, {Cmd: sel("poll:"), Fn: poll}, {Cmd: sel("applicationShouldTerminate:"), Fn: mayQuit},
		{Cmd: sel("applicationShouldTerminateAfterLastWindowClosed:"), Fn: func(_ id, _ objc.SEL, _ id) bool { return true }},
	})
	if err != nil {
		panic(err)
	}
	delegate = send(id(cl), "new")
	send(app, "setDelegate:", delegate)
	menu()
	window = send(send(class("NSWindow"), "alloc"), "initWithContentRect:styleMask:backing:defer:", frame(0, 0, 504, 424), 7, 2, false)
	send(window, "setReleasedWhenClosed:", false)
	title(window, "Kufar Apple Bot")
	root = send(window, "contentView")
	image := view("NSImageView", 22, 340, 66, 66)
	send(image, "setImageScaling:", 3)
	// Avoid synchronously waiting on IconServices before AppKit's event loop starts.
	bundle := send(class("NSBundle"), "mainBundle")
	iconPath := send(bundle, "pathForResource:ofType:", str("AppIcon"), str("icns"))
	if iconPath != 0 {
		icon := send(send(class("NSImage"), "alloc"), "initWithContentsOfFile:", iconPath)
		send(image, "setImage:", icon)
		send(icon, "release")
	}
	label("Kufar Apple Bot", 101, 367, 328, 30, 23, 0.35, "label")
	label("Мониторинг объявлений", 102, 346, 322, 21, 13, 0, "secondaryLabel")
	label("v"+version, 422, 359, 73, 23, 12, 0, "secondaryLabel")
	divider(326)
	state = label("Проверка…", 28, 278, 448, 29, 20, 0.28, "label")
	detail = label("", 28, 222, 448, 52, 13, 0, "secondaryLabel")
	caption = label("Токен", 28, 185, 69, 24, 13, 0.23, "label")
	token = view("NSSecureTextField", 96, 184, 378, 27)
	send(token, "setPlaceholderString:", str("Токен бота от @BotFather"))
	send(token, "setBezeled:", true)
	send(token, "setEditable:", true)
	primary = button("Запустить бота", 20, 134, 224)
	telegram = button("Открыть Telegram", 248, 134, 236)
	send(primary, "setKeyEquivalent:", str("\r"))
	divider(116)
	login = button("Войти в Куфар", 20, 61, 224)
	browse = button("Открыть Куфар", 248, 61, 236)
	foot = label("Для просмотра используется отдельный профиль Chrome.", 28, 9, 450, 42, 12, 0, "secondaryLabel")
	home, homeErr := os.UserHomeDir()
	exe, exeErr := os.Executable()
	dir := dataDir(home)
	contents := filepath.Dir(filepath.Dir(exe))
	ctrl = newController(filepath.Join(contents, "Helpers", "node"), filepath.Join(contents, "Resources", "bot", "mac-worker.js"), dir)
	if homeErr != nil || exeErr != nil || !filepath.IsAbs(home) || os.MkdirAll(dir, 0700) != nil {
		message("Нет доступа к данным", "Проверьте доступ к папке Application Support в домашнем каталоге.", "systemRed")
		enabled(primary, false)
		enabled(telegram, false)
		enabled(login, false)
		enabled(browse, false)
		hide(token, true)
		hide(caption, true)
	} else {
		begin("status", "")
		refresh()
	}
	send(class("NSTimer"), "scheduledTimerWithTimeInterval:target:selector:userInfo:repeats:", 0.15, delegate, sel("poll:"), id(0), true)
	send(window, "center")
	send(window, "makeKeyAndOrderFront:", id(0))
	send(app, "activateIgnoringOtherApps:", true)
	if offlineCheck {
		println("offline check: entering event loop, status worker started:", ctrl.tasks["status"] != nil)
	}
	send(app, "run")
}

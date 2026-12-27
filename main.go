package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type Bounds struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type surface struct {
	view    *ui.Signal[*mygo.WebView]
	box     *ui.Signal[Bounds]
	visible *ui.Signal[bool]
}

func newSurface() *surface {
	return &surface{ui.NewSignal[*mygo.WebView](nil), ui.NewSignal(Bounds{}), ui.NewSignal(false)}
}

func (layer *surface) render() {
	ui.Dynamic(func() {
		view := layer.view.Get()
		if view == nil {
			return
		}
		ui.WebView(view).Style(s.Position(s.Absolute), s.Dynamic(func() s.Attr {
			rect := layer.box.Get()
			return s.Of(s.Left(rect.X), s.Top(rect.Y), s.Width(rect.Width), s.Height(rect.Height))
		})).Hidden(func() bool { return !layer.visible.Get() })
	})
}

func (layer *surface) destroy() {
	if view := layer.view.Peek(); view != nil {
		layer.visible.Set(false)
		layer.view.Set(nil)
		view.Destroy()
	}
}

type Desktop struct {
	win           *mygo.Window
	main          *mygo.WebView
	content       *ui.Signal[*mygo.WebView]
	menuReady     bool
	menuPending   Document
	layers        map[string]*surface
	store         *Storage
	timer         *time.Timer
	closing       bool
	canClose      bool
	quitAfterSave bool
	closeTimer    *time.Timer
	offline       bool
}

var PageUpdate = mygo.NewEvent[PageState]("pageUpdate")
var MenuState = mygo.NewEvent[Document]("menuState")
var MenuPhase = mygo.NewEvent[Document]("menuPhase")
var MenuMessage = mygo.NewEvent[Document]("menuMessage")
var Closing = mygo.NewEvent[bool]("closing")
var Dropped = mygo.NewEvent[Drop]("dropped")
var NavHistory = mygo.NewEvent[string]("navHistory")

type Drop struct {
	X     int       `json:"x"`
	Y     int       `json:"y"`
	Files []Torrent `json:"files"`
}

func (desk *Desktop) emitNav(dir string) {
	if desk.main == nil {
		return
	}
	if layer := desk.layers["login"]; layer != nil && layer.visible.Peek() {
		return
	}
	if layer := desk.layers["dashboard"]; layer != nil && layer.visible.Peek() {
		if view := layer.view.Peek(); view != nil {
			if dir == "back" && view.Page().CanGoBack() {
				view.Page().GoBack()
			} else if dir == "forward" && view.Page().CanGoForward() {
				view.Page().GoForward()
			}
		}
		return
	}
	NavHistory.EmitPage(desk.main.Page(), dir)
}

func (desk *Desktop) render() {
	ui.Shortcut(0, ui.KeyBack, func() { desk.emitNav("back") })
	ui.Shortcut(0, ui.KeyForward, func() { desk.emitNav("forward") })
	ui.Box().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.Dynamic(func() {
			if app := desk.content.Get(); app != nil {
				ui.WebView(app).Style(s.Width(s.Fill), s.Height(s.Fill))
			}
		})
		for _, name := range []string{"dashboard", "login", "menu"} {
			desk.layers[name].render()
		}
	})
}

func (desk *Desktop) open() {
	desk.content = ui.NewSignal[*mygo.WebView](nil)
	desk.layers = map[string]*surface{"dashboard": newSurface(), "login": newSurface(), "menu": newSurface()}
	desk.closing = false
	desk.canClose = false
	desk.quitAfterSave = false
	background := "#fafafa"
	if raw, _ := desk.store.read("config.json"); len(raw) > 0 {
		var config struct {
			Settings struct{ Appearance struct{ Mode string } }
		}
		if json.Unmarshal(raw, &config) == nil && config.Settings.Appearance.Mode == "dark" {
			background = "#191a1b"
		}
	}
	win := mygo.NewWindow(mygo.WindowOptions{Title: "AniBT Publish", Width: 1280, Height: 800, MinWidth: 960, MinHeight: 600, Frameless: true, Hidden: true, BackgroundColor: background, Content: ui.View(desk.render)})
	desk.win = win
	app, err := win.NewWebView(mygo.WebViewOptions{URL: "/", BackgroundColor: background})
	if err != nil {
		log.Fatal(err)
	}
	desk.main = app
	desk.content.Set(app)
	app.Page().OnWillNavigate(func(event *mygo.NavigateEvent) {
		if !sameDocument(app.Page().URL(), event.URL) {
			event.PreventDefault()
			external(event.URL)
		}
	})
	app.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions { external(req.URL); return nil })
	app.Page().OnContextMenu(func(event *mygo.ContextMenuEvent) {
		if !event.Editable && strings.TrimSpace(event.SelectionText) == "" {
			event.PreventDefault()
			return
		}
		if event.Menu != nil {
			event.Menu.Remove(
				mygo.ContextMenuBack,
				mygo.ContextMenuForward,
				mygo.ContextMenuReload,
				mygo.ContextMenuStop,
				mygo.ContextMenuPrint,
				mygo.ContextMenuShare,
				mygo.ContextMenuSearchWeb,
				mygo.ContextMenuInspect,
				"saveAs",
				"moreTools",
			)
		}
	})
	app.Page().OnDidFinishLoad(func() {
		if !win.IsVisible() {
			win.Show()
			app.Focus()
		}
	})
	app.Page().OnDidFailLoad(func(failure *mygo.LoadError) {
		log.Printf("main page failed to load: code %d", failure.Code)
		win.Show()
	})
	app.Page().OnRenderProcessGone(func(reason string) { log.Printf("main renderer stopped: %s", reason) })
	win.OnFileDrop(func(event *mygo.FileDropEvent) {
		if runtime.GOOS == "linux" {
			go func() { Dropped.EmitPage(app.Page(), Drop{event.X, event.Y, readFiles(event.Paths)}) }()
		}
	})
	win.OnClose(func(event *mygo.CloseEvent) {
		if desk.canClose || !win.IsVisible() {
			return
		}
		event.PreventDefault()
		if desk.closing {
			return
		}
		desk.closing = true
		Closing.EmitPage(app.Page(), true)
		desk.closeTimer = time.AfterFunc(15*time.Second, func() {
			mygo.RunOnMain(func() {
				if desk.win == win && desk.closing {
					desk.finishClose()
				}
			})
		})
	})
	win.OnClosed(func() {
		if desk.closeTimer != nil {
			desk.closeTimer.Stop()
		}
		if desk.timer != nil {
			desk.timer.Stop()
		}
		desk.main = nil
		desk.win = nil
	})
}

func (desk *Desktop) finishClose() {
	if !desk.closing || desk.win == nil {
		return
	}
	if desk.closeTimer != nil {
		desk.closeTimer.Stop()
	}
	desk.canClose = true
	if desk.quitAfterSave {
		mygo.App.Quit()
	} else {
		desk.win.Close()
	}
}

func sameDocument(first, second string) bool {
	return strings.SplitN(first, "#", 2)[0] == strings.SplitN(second, "#", 2)[0]
}
func external(raw string) {
	if strings.HasPrefix(raw, "https://") {
		go mygo.Shell.OpenExternal(raw)
	}
}
func onAniBT(raw string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && parsed.Scheme == "https" && parsed.Host == "anibt.net" && parsed.User == nil
}

func (desk *Desktop) Window(action string) {
	mygo.RunOnMain(func() {
		if desk.win == nil {
			return
		}
		switch action {
		case "minimize":
			desk.win.Minimize()
		case "maximize":
			desk.win.ToggleMaximize()
		case "close":
			desk.win.Close()
		case "saved":
			desk.finishClose()
		case "resume":
			if desk.closeTimer != nil {
				desk.closeTimer.Stop()
			}
			desk.closing = false
			desk.quitAfterSave = false
		}
	})
}

func (desk *Desktop) Fonts() []string {
	var names []string
	for _, family := range ui.FontFamilies() {
		names = append(names, family.Name)
	}
	return names
}

func (desk *Desktop) allow(ctx context.Context, info mygo.CallInfo, next func(context.Context) (any, error)) (any, error) {
	allowed := false
	mygo.RunOnMain(func() {
		caller := mygo.CallerPage(ctx)
		if desk.main != nil && caller == desk.main.Page() {
			allowed = true
			return
		}
		if layer := desk.layers["menu"]; layer != nil && info.Method == "Desktop.MenuReply" {
			if view := layer.view.Peek(); view != nil && caller == view.Page() {
				allowed = true
			}
		}
	})
	if !allowed {
		return nil, errors.New("禁止访问本地服务")
	}
	return next(ctx)
}

func crashLog() (*os.File, error) {
	dir := os.Getenv("ABP_DATA_DIR")
	if !filepath.IsAbs(dir) {
		var err error
		dir, err = mygo.App.Path(mygo.PathLogs)
		if err != nil {
			return nil, err
		}
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	return os.OpenFile(filepath.Join(dir, "abp-crash.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
}

func main() {
	if os.Getenv("MYGO_GENERATE") == "" {
		if file, err := crashLog(); err == nil {
			defer file.Close()
			log.SetOutput(file)
			debug.SetCrashOutput(file, debug.CrashOptions{})
			if os.Getenv("ABP_DEBUG") == "1" {
				log.Printf("boot: disableGPU=%t platform=%s", os.Getenv("ANIBT_DISABLE_GPU") == "1", runtime.GOOS)
			}
		}
	}
	if os.Getenv("ANIBT_DISABLE_GPU") == "1" && runtime.GOOS == "windows" {
		os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")+" --disable-gpu")
	}
	if dir := os.Getenv("ABP_DATA_DIR"); filepath.IsAbs(dir) {
		mygo.App.SetPath(mygo.PathUserData, filepath.Join(dir, ".webview"))
		mygo.App.SetPath(mygo.PathCache, filepath.Join(dir, ".cache"))
	}
	if os.Getenv("MYGO_GENERATE") == "" && !mygo.App.RequestSingleInstanceLock() {
		return
	}
	store := &Storage{}
	desk := &Desktop{store: store, offline: os.Getenv("ABP_OFFLINE") == "1"}
	network := &Network{offline: desk.offline}
	pool := &Torrents{storage: store}
	covers := newCovers(store, network)
	mygo.Bind(desk, store, network, pool, covers, &Publisher{pool, network})
	mygo.Intercept(desk.allow)
	mygo.App.OnSecondInstance(func([]string, string) {
		if desk.win != nil {
			desk.win.Restore()
			desk.win.Focus()
		} else {
			desk.open()
		}
	})
	if runtime.GOOS == "darwin" {
		mygo.App.OnBeforeQuit(func(event *mygo.QuitEvent) {
			if !event.SessionEnding && desk.win != nil && desk.win.IsVisible() && !desk.canClose {
				desk.quitAfterSave = true
			}
		})
		mygo.App.OnWindowAllClosed(func() {})
		mygo.App.OnActivate(func(bool) {
			if desk.win == nil {
				desk.open()
			}
		})
	}
	mygo.App.WhenReady(func() {
		dir, err := defaultDirectory()
		if err == nil {
			err = store.init(dir)
		}
		if err != nil {
			mygo.Dialog.Message(mygo.MessageOptions{Title: "AniBT Publish", Message: err.Error()})
			mygo.App.Quit()
			return
		}
		desk.open()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

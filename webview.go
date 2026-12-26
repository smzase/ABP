package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const clipboardPolicy = `(() => {
  if (!globalThis.Clipboard) return
  const permitted = window === window.top && location.origin === 'https://anibt.net'
  const denied = async () => { throw new DOMException('Clipboard access denied', 'NotAllowedError') }
  for (const method of permitted ? ['read', 'readText'] : ['read', 'readText', 'write', 'writeText']) {
    if (method in Clipboard.prototype) Object.defineProperty(Clipboard.prototype, method, { value: denied })
  }
})()`

type PageState struct {
	Name    string `json:"name"`
	URL     string `json:"url"`
	Back    bool   `json:"back"`
	Forward bool   `json:"forward"`
	Event   string `json:"event"`
	Failure string `json:"failure"`
}

func state(name string, page *mygo.Page, event, failure string) PageState {
	return PageState{name, page.URL(), page.CanGoBack(), page.CanGoForward(), event, failure}
}

func (desk *Desktop) createPage(name string) (*mygo.WebView, error) {
	if desk.win == nil || desk.layers[name] == nil {
		return nil, errors.New("窗口已关闭")
	}
	if view := desk.layers[name].view.Peek(); view != nil {
		return view, nil
	}
	opts := mygo.WebViewOptions{Transparent: name == "menu"}
	if name == "menu" {
		desk.menuReady, desk.menuPending = false, nil
		opts.URL = "/dashboard-menu.html"
	} else {
		jar, _ := accountJar("", "anibt")
		opts.Page = mygo.PageOptions{Session: jar.session, Untrusted: true, PreloadScript: clipboardPolicy, PreloadAllFrames: true}
	}
	view, err := desk.win.NewWebView(opts)
	if err != nil {
		return nil, err
	}
	desk.layers[name].view.Set(view)
	page := view.Page()
	page.OnRenderProcessGone(func(reason string) { log.Printf("%s renderer stopped: %s", name, reason) })
	if name == "menu" {
		page.OnWillNavigate(func(event *mygo.NavigateEvent) { event.PreventDefault() })
		page.SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
		return view, nil
	}
	notify := func(event, failure string) {
		if desk.main != nil && desk.layers[name].view.Peek() == view {
			PageUpdate.EmitPage(desk.main.Page(), state(name, page, event, failure))
		}
	}
	page.OnWillNavigate(func(event *mygo.NavigateEvent) {
		if desk.offline {
			event.PreventDefault()
			return
		}
		if !onAniBT(event.URL) {
			event.PreventDefault()
			if event.UserInitiated {
				external(event.URL)
			}
		}
	})
	page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		if desk.offline {
			return nil
		}
		if onAniBT(req.URL) {
			page.LoadURL(req.URL)
		} else if req.UserInitiated {
			external(req.URL)
		}
		return nil
	})
	page.OnDidNavigate(func(string) { notify("navigate", "") })
	page.OnDOMReady(func() { notify("ready", "") })
	page.OnDidFinishLoad(func() { notify("loaded", "") })
	page.OnDidFailLoad(func(failure *mygo.LoadError) {
		notify("failed", fmt.Sprintf("AniBT 页面加载失败（%d）", failure.Code))
	})
	return view, nil
}

func (desk *Desktop) Page(name, action string) (PageState, error) {
	var result PageState
	var err error
	mygo.RunOnMain(func() {
		if name != "login" && name != "dashboard" {
			err = errors.New("无效的网页")
			return
		}
		layer := desk.layers[name]
		if action == "destroy" {
			layer.destroy()
			if name == "dashboard" {
				desk.layers["menu"].destroy()
			}
			return
		}
		view := layer.view.Peek()
		if view == nil && onAniBT(action) {
			view, err = desk.createPage(name)
		}
		if view == nil {
			return
		}
		page := view.Page()
		if action == page.URL() && onAniBT(action) {
			result = state(name, page, "unchanged", "")
			return
		}
		if desk.offline {
			if onAniBT(action) || action == "reload" {
				address := action
				if action == "reload" {
					address = page.URL()
				}
				page.LoadHTML(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'"><link rel="icon" href="data:,"><title>Offline `+name+`</title>`, address)
			}
			result = state(name, page, "state", "")
			return
		}
		switch action {
		case "back":
			if page.CanGoBack() {
				page.GoBack()
			}
		case "forward":
			if page.CanGoForward() {
				page.GoForward()
			}
		case "reload":
			page.Reload()
		case "state":
		default:
			if !onAniBT(action) {
				err = errors.New("禁止访问站外页面")
				return
			}
			err = page.LoadURL(action)
		}
		result = state(name, page, "state", "")
	})
	return result, err
}

func (desk *Desktop) Inspect(ctx context.Context, name, script string) (any, error) {
	var page *mygo.Page
	mygo.RunOnMain(func() {
		if name == "login" || name == "dashboard" {
			if view := desk.layers[name].view.Peek(); view != nil && onAniBT(view.Page().URL()) {
				page = view.Page()
			}
		}
	})
	if page == nil {
		return nil, errors.New("AniBT 页面尚未就绪")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return page.EvalContext(ctx, script)
}

func (desk *Desktop) Place(name string, bounds Bounds, visible, focus bool) {
	mygo.RunOnMain(func() {
		layer := desk.layers[name]
		if layer == nil || desk.win == nil {
			return
		}
		width, height := desk.win.ContentSize()
		bounds.X = max(0, min(float64(width), math.Round(bounds.X)))
		bounds.Y = max(44, min(float64(height), math.Round(bounds.Y)))
		bounds.Width = max(0, min(float64(width)-bounds.X, math.Round(bounds.Width)))
		bounds.Height = max(0, min(float64(height)-bounds.Y, math.Round(bounds.Height)))
		layer.box.Set(bounds)
		layer.visible.Set(visible && bounds.Width > 0 && bounds.Height > 0)
		if view := layer.view.Peek(); view != nil && visible && focus {
			view.Focus()
		}
		if name == "dashboard" {
			if desk.timer != nil {
				desk.timer.Stop()
				desk.timer = nil
			}
			if !visible {
				desk.layers["menu"].destroy()
				desk.timer = time.AfterFunc(15*time.Minute, func() {
					mygo.RunOnMain(func() {
						if !layer.visible.Peek() && desk.win != nil && layer == desk.layers[name] {
							layer.destroy()
						}
					})
				})
			}
		}
	})
}

func (desk *Desktop) Menu(data Document) error {
	var err error
	mygo.RunOnMain(func() {
		if !desk.layers["dashboard"].visible.Peek() {
			err = errors.New("仪表盘未打开")
			return
		}
		view, createErr := desk.createPage("menu")
		if createErr != nil {
			err = createErr
			return
		}
		if !desk.menuReady {
			desk.menuPending = data
		} else if _, ok := data["phase"]; ok {
			err = MenuPhase.EmitPage(view.Page(), data)
		} else {
			err = MenuState.EmitPage(view.Page(), data)
		}
	})
	return err
}

func (desk *Desktop) MenuReply(data Document) error {
	var err error
	mygo.RunOnMain(func() {
		if data["type"] == "ready" {
			desk.menuReady = true
			if view := desk.layers["menu"].view.Peek(); view != nil && desk.menuPending != nil {
				err = MenuState.EmitPage(view.Page(), desk.menuPending)
				desk.menuPending = nil
			}
			return
		}
		if desk.main != nil {
			err = MenuMessage.EmitPage(desk.main.Page(), data)
		}
	})
	return err
}

func (desk *Desktop) Agent() string {
	var agent string
	mygo.RunOnMain(func() {
		if desk.main != nil {
			agent = desk.main.Page().UserAgent()
		}
	})
	return strings.TrimSpace(agent)
}

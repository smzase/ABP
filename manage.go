package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

var (
	slugPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$`)
	digitsPattern  = regexp.MustCompile(`^\d+$`)
	hex40Pattern   = regexp.MustCompile(`^[0-9a-fA-F]{40}$`)
	dmhyMlistPath  = regexp.MustCompile(`^/topics/mlist(?:/scope/team)?(?:/page/\d+)?$`)
	dmhyDelPath    = regexp.MustCompile(`^/topics/del/id/\d+$`)
	nyaaUserPath   = regexp.MustCompile(`^/user/[^/?#]+$`)
	nyaaEditPath   = regexp.MustCompile(`^/view/\d+/edit$`)
	acgripPostPath = regexp.MustCompile(`^/posts/\d+$`)
	acgripBearerRe = regexp.MustCompile(`(?i)^Bearer\s+`)
	acgripTpxRe    = regexp.MustCompile(`(?i)^tpx://(?:www\.)?acg\.rip/+`)
	acgripLegacyRe = regexp.MustCompile(`(?i)^https://(?:www\.)?acg\.rip/api/post$`)
	acgripTailRe   = regexp.MustCompile(`(?i)/(?:posts|me|categories)$`)
)

const (
	acgripPublishV1 = "https://acg.rip/api/ncp/publish/v1"
	acgripSandboxV1 = "https://acg.rip/api/ncp/sandbox/v1"
)

func normalizeAcgripToken(raw string) string {
	token := strings.TrimSpace(raw)
	token = acgripBearerRe.ReplaceAllString(token, "")
	token = acgripTpxRe.ReplaceAllString(token, "")
	return strings.TrimSpace(token)
}

func acgripBaseURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" || acgripLegacyRe.MatchString(trimmed) {
		return acgripPublishV1, nil
	}
	trimmed = acgripTailRe.ReplaceAllString(trimmed, "")
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme != "https" || (strings.ToLower(parsed.Host) != "acg.rip" && strings.ToLower(parsed.Host) != "www.acg.rip") {
		return "", errors.New("无效的 ACG.RIP API 地址")
	}
	switch strings.ToLower(parsed.Path) {
	case "/api/ncp/publish/v1":
		return acgripPublishV1, nil
	case "/api/ncp/sandbox/v1":
		return acgripSandboxV1, nil
	default:
		return "", errors.New("ACG.RIP API 地址仅支持官方生产或沙盒 v1 基地址")
	}
}

func validSlug(value string) bool {
	return slugPattern.MatchString(value)
}

type ManageDeleteTarget struct {
	RemoteID string            `json:"remoteId"`
	InfoHash string            `json:"infoHash"`
	Origin   string            `json:"origin"`
	Scope    string            `json:"scope"`
	Token    string            `json:"token"`
	Fields   map[string]string `json:"fields"`
}

type AcgnxWebPage struct {
	Path      string `json:"path"`
	URL       string `json:"url"`
	HTML      string `json:"html"`
	LoggedIn  bool   `json:"loggedIn"`
	Challenge bool   `json:"challenge"`
}

type AcgnxWebResult struct {
	OK                bool           `json:"ok"`
	LoggedIn          bool           `json:"loggedIn"`
	Pages             []AcgnxWebPage `json:"pages"`
	UserAgent         string         `json:"userAgent"`
	Error             string         `json:"error,omitempty"`
	NeedsLogin        bool           `json:"needsLogin,omitempty"`
	NeedsVerification bool           `json:"needsVerification,omitempty"`
	NotFound          bool           `json:"notFound,omitempty"`
}

func validateAcgnxPath(raw string) (string, error) {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "" || parsed.Host != "" || parsed.Path != "/user.php" {
		return "", errors.New("无效的末日动漫路径")
	}
	query := parsed.Query()
	o := query.Get("o")
	if o != "data" && o != "myaccount" {
		return "", errors.New("不允许的末日动漫页面")
	}
	parts := []string{"o=" + url.QueryEscape(o)}
	if t := query.Get("type"); t == "team" {
		parts = append(parts, "type=team")
	}
	if p := query.Get("page"); p != "" && digitsPattern.MatchString(p) {
		parts = append(parts, "page="+p)
	}
	if kw := strings.TrimSpace(query.Get("keyword")); kw != "" {
		parts = append(parts, "keyword="+url.QueryEscape(kw))
	}
	return "/user.php?" + strings.Join(parts, "&"), nil
}

func manageFetchRequest(site string, account Account, rawPath string) (request, error) {
	call := request{method: "GET", headers: map[string]string{"User-Agent": account.agent()}, timeout: 25 * time.Second}
	switch site {
	case "mikan":
		parsed, err := url.Parse(rawPath)
		if err != nil || parsed.Scheme != "" || parsed.Host != "" {
			return call, errors.New("无效的蜜柑管理路径")
		}
		if parsed.Path == "/Home/AntiforgeryToken" {
			call.address = sites["mikan"] + parsed.Path
			call.noRedirect = true
			return call, nil
		}
		if parsed.Path != "/Home/ManagePublish" {
			return call, errors.New("无效的蜜柑管理路径")
		}
		call.address = sites["mikan"] + parsed.Path
		if p := parsed.Query().Get("page"); p != "" && digitsPattern.MatchString(p) {
			call.address += "?page=" + p
		}
		call.noRedirect = true
	case "nyaa":
		parsed, err := url.Parse(rawPath)
		if err != nil || parsed.Scheme != "" || parsed.Host != "" {
			return call, errors.New("无效的 Nyaa 路径")
		}
		if parsed.Path == "/profile" || nyaaEditPath.MatchString(parsed.Path) {
			call.address = sites["nyaa"] + parsed.Path
			call.noRedirect = true
			return call, nil
		}
		if !nyaaUserPath.MatchString(parsed.Path) {
			return call, errors.New("不允许的 Nyaa 页面")
		}
		clean := url.Values{}
		for _, key := range []string{"p", "q", "f", "c"} {
			if value := parsed.Query().Get(key); value != "" {
				clean.Set(key, value)
			}
		}
		call.address = sites["nyaa"] + parsed.EscapedPath()
		if encoded := clean.Encode(); encoded != "" {
			call.address += "?" + encoded
		}
	case "dmhy":
		target, err := url.Parse(rawPath)
		if err != nil {
			return call, errors.New("无效的动漫花园地址")
		}
		if target.Scheme == "" && target.Host == "" {
			target, err = url.Parse("https://www.dmhy.org" + rawPath)
			if err != nil {
				return call, errors.New("无效的动漫花园地址")
			}
		}
		if target.Scheme != "https" || !dmhyHost(target.Host) {
			return call, errors.New("不允许的动漫花园主机")
		}
		if !dmhyMlistPath.MatchString(target.Path) && !dmhyDelPath.MatchString(target.Path) {
			return call, errors.New("不允许的动漫花园路径")
		}
		address := "https://" + target.Host + target.Path
		if kw := strings.TrimSpace(target.Query().Get("keyword")); kw != "" && dmhyMlistPath.MatchString(target.Path) {
			address += "?" + url.Values{"keyword": {kw}}.Encode()
		}
		call.address = address
		call.noRedirect = dmhyDelPath.MatchString(target.Path)
	case "bangumiMoe":
		parsed, err := url.Parse(rawPath)
		if err != nil || parsed.Scheme != "" || parsed.Host != "" {
			return call, errors.New("无效的萌番组接口路径")
		}
		if parsed.Path == "/api/v2/torrent/search" {
			q := strings.TrimSpace(parsed.Query().Get("query"))
			if q == "" {
				return call, errors.New("缺少萌番组搜索关键词")
			}
			body := Document{"query": q}
			if p := parsed.Query().Get("p"); p != "" && digitsPattern.MatchString(p) {
				if pageNum, parseErr := strconv.Atoi(p); parseErr == nil && pageNum > 1 {
					body["p"] = pageNum
				}
			}
			call.address = sites["bangumiMoe"] + "/api/v2/torrent/search"
			call.headers["Origin"] = sites["bangumiMoe"]
			if err := call.postJSON(body); err != nil {
				return call, err
			}
			return call, nil
		}
		switch parsed.Path {
		case "/api/torrent/my", "/api/torrent/team", "/api/team/myteam", "/api/user/session":
		default:
			return call, errors.New("不允许的萌番组接口")
		}
		clean := url.Values{}
		if p := parsed.Query().Get("p"); p != "" && digitsPattern.MatchString(p) {
			clean.Set("p", p)
		}
		if teamID := strings.TrimSpace(parsed.Query().Get("team_id")); teamID != "" {
			clean.Set("team_id", teamID)
		}
		call.address = sites["bangumiMoe"] + parsed.Path
		if encoded := clean.Encode(); encoded != "" {
			call.address += "?" + encoded
		}
	case "acgnxAsia", "acgnxGlobal":
		validated, err := validateAcgnxPath(rawPath)
		if err != nil {
			return call, err
		}
		call.address = sites[site] + validated
	case "acgrip":
		parsed, err := url.Parse(rawPath)
		if err != nil || parsed.Scheme != "" || parsed.Host != "" {
			return call, errors.New("无效的 ACG.RIP 请求路径")
		}
		if parsed.Path == "/api/public/posts" {
			query := parsed.Query()
			clean := url.Values{}
			if tid := query.Get("team_id"); tid != "" && digitsPattern.MatchString(tid) {
				clean.Set("team_id", tid)
			}
			if uid := query.Get("user_id"); uid != "" && digitsPattern.MatchString(uid) {
				clean.Set("user_id", uid)
			}
			if order := query.Get("order"); order == "time" || order == "works" {
				clean.Set("order", order)
			}
			if page := query.Get("page"); page != "" && digitsPattern.MatchString(page) {
				clean.Set("page", page)
			}
			if term := strings.TrimSpace(query.Get("term")); term != "" {
				clean.Set("term", term)
			}
			if count := query.Get("count"); count == "1" {
				clean.Set("count", "1")
			}
			call.address = sites["acgrip"] + "/api/public/posts"
			if encoded := clean.Encode(); encoded != "" {
				call.address += "?" + encoded
			}
			return call, nil
		}
		if parsed.Path != "/me" && parsed.Path != "/categories" && !acgripPostPath.MatchString(parsed.Path) {
			return call, errors.New("不允许的 ACG.RIP 接口路径")
		}
		base, err := acgripBaseURL(account.APIURL)
		if err != nil {
			return call, err
		}
		token := normalizeAcgripToken(account.Token)
		if token == "" {
			return call, errors.New("请先填写 ACG.RIP API Token")
		}
		call.address = base + parsed.Path
		call.headers["Authorization"] = "Bearer " + token
		call.noRedirect = true
	default:
		return call, errors.New("不支持该站点的发布管理")
	}
	return call, nil
}

func manageDeleteRequest(site string, account Account, target ManageDeleteTarget) (request, error) {
	call := request{method: "POST", headers: map[string]string{"User-Agent": account.agent()}, timeout: 30 * time.Second}
	switch site {
	case "mikan":
		hash := strings.ToLower(strings.TrimSpace(target.InfoHash))
		if hash == "" {
			hash = strings.ToLower(strings.TrimSpace(target.RemoteID))
		}
		if !hex40Pattern.MatchString(hash) {
			return call, errors.New("无效的蜜柑种子哈希")
		}
		token := strings.TrimSpace(target.Token)
		if token == "" {
			return call, errors.New("缺少蜜柑防伪令牌")
		}
		call.address = sites["mikan"] + "/Home/DeletePublishedEpisode/" + hash
		call.headers["RequestVerificationToken"] = token
		call.headers["X-Requested-With"] = "XMLHttpRequest"
		call.headers["Origin"] = sites["mikan"]
		call.headers["Referer"] = sites["mikan"] + "/Home/ManagePublish"
		call.noRedirect = true
	case "nyaa":
		id := strings.TrimSpace(target.RemoteID)
		if !digitsPattern.MatchString(id) {
			return call, errors.New("无效的 Nyaa 种子 ID")
		}
		editURL := sites["nyaa"] + "/view/" + id + "/edit"
		call.address = editURL
		call.headers["Content-Type"] = "application/x-www-form-urlencoded"
		call.headers["Origin"] = sites["nyaa"]
		call.headers["Referer"] = editURL
		call.body = []byte(url.Values{"delete": {"Delete"}}.Encode())
		call.noRedirect = true
	case "dmhy":
		id := strings.TrimSpace(target.RemoteID)
		if !digitsPattern.MatchString(id) {
			return call, errors.New("无效的动漫花园资源 ID")
		}
		origin := strings.TrimRight(strings.TrimSpace(target.Origin), "/")
		if origin == "" {
			origin = "https://www.dmhy.org"
		}
		parsedOrigin, err := url.Parse(origin)
		if err != nil || parsedOrigin.Scheme != "https" || !dmhyHost(parsedOrigin.Host) {
			return call, errors.New("无效的动漫花园主机")
		}
		if len(target.Fields) == 0 {
			return call, errors.New("缺少动漫花园确认表单字段")
		}
		form := url.Values{}
		for key, value := range target.Fields {
			if strings.TrimSpace(key) != "" {
				form.Set(key, value)
			}
		}
		if len(form) == 0 {
			return call, errors.New("缺少动漫花园确认表单字段")
		}
		delURL := "https://" + parsedOrigin.Host + "/topics/del/id/" + id
		call.address = delURL
		call.headers["Content-Type"] = "application/x-www-form-urlencoded"
		call.headers["Origin"] = "https://" + parsedOrigin.Host
		call.headers["Referer"] = delURL
		call.body = []byte(form.Encode())
		call.noRedirect = true
	case "bangumiMoe":
		id := strings.TrimSpace(target.RemoteID)
		if id == "" {
			return call, errors.New("无效的萌番组资源 ID")
		}
		call.address = sites["bangumiMoe"] + "/api/torrent/remove"
		call.headers["Origin"] = sites["bangumiMoe"]
		if err := call.postJSON(Document{"_id": id}); err != nil {
			return call, err
		}
	case "acgrip":
		id := strings.TrimSpace(target.RemoteID)
		if !digitsPattern.MatchString(id) {
			return call, errors.New("无效的 ACG.RIP 帖子 ID")
		}
		base, err := acgripBaseURL(account.APIURL)
		if err != nil {
			return call, err
		}
		token := normalizeAcgripToken(account.Token)
		if token == "" {
			return call, errors.New("请先填写 ACG.RIP API Token")
		}
		call.method = "DELETE"
		call.address = base + "/posts/" + id
		call.headers["Authorization"] = "Bearer " + token
		call.noRedirect = true
	default:
		return call, errors.New("该站点请使用对应删除接口")
	}
	return call, nil
}

func (network *Network) ManageFetch(ctx context.Context, group, site string, account Account, path string) (Reply, error) {
	call, err := manageFetchRequest(site, account, path)
	if err != nil {
		return Reply{}, err
	}
	if jar, jarErr := accountJar(group, site); jarErr == nil {
		call.jar = jar
	}
	return network.send(ctx, call)
}

func (network *Network) ManageDelete(ctx context.Context, group, site string, account Account, target ManageDeleteTarget) (Reply, error) {
	call, err := manageDeleteRequest(site, account, target)
	if err != nil {
		return Reply{}, err
	}
	if site != "acgrip" {
		jar, err := accountJar(group, site)
		if err != nil {
			return Reply{}, err
		}
		call.jar = jar
	}
	return network.send(ctx, call)
}

const acgnxInspectScript = `(() => {
  const ready = document.readyState;
  const href = location.href;
  const title = document.title || '';
  const body = document.body ? document.body.innerHTML : '';
  const text = document.body ? (document.body.innerText || '') : '';
  const challenge = /Just a moment|请稍候|請稍候/i.test(title)
    || /ALTCHA Sentinel|Your request has been blocked|正在进行安全验证|正在進行安全驗證/i.test(text)
    || !!document.querySelector('#challenge-running, .cf-challenge, [id*="cf-chl"], altcha-widget, iframe[src*="challenges.cloudflare.com"]');
  const hasLogout = !!document.querySelector('a[href*="act=logout"]');
  const hasTable = !!document.querySelector('table.list_style');
  const hasLoginForm = /o=login/i.test(href) && !hasLogout;
  const loggedIn = hasLogout || hasTable || /用戶名稱|用户名称|帳戶權限|账户权限/.test(text);
  const navMarker = String(window.__abpNavMarker || '');
  return JSON.stringify({ ready, href, challenge, hasLoginForm, loggedIn, hasTable, navMarker, html: body });
})()`

type acgnxDomSnapshot struct {
	Ready        string `json:"ready"`
	Href         string `json:"href"`
	Challenge    bool   `json:"challenge"`
	HasLoginForm bool   `json:"hasLoginForm"`
	LoggedIn     bool   `json:"loggedIn"`
	HasTable     bool   `json:"hasTable"`
	NavMarker    string `json:"navMarker"`
	HTML         string `json:"html"`
}

func waitAcgnxSettled(ctx context.Context, win *mygo.Window, page *mygo.Page, closed <-chan struct{}, interactive bool, needTable bool, staleMarker string) (acgnxDomSnapshot, bool, error) {
	var snap acgnxDomSnapshot
	shown := false
	deadline := time.Now().Add(25 * time.Second)
	for {
		select {
		case <-ctx.Done():
			return snap, shown, ctx.Err()
		case <-closed:
			return snap, shown, errors.New("已取消末日动漫验证窗口")
		default:
		}
		if time.Now().After(deadline) {
			if snap.Challenge {
				return snap, shown, errors.New("等待末日动漫人机验证超时")
			}
			return snap, shown, errors.New("末日动漫页面加载超时")
		}
		evalCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		raw, err := page.EvalContext(evalCtx, acgnxInspectScript)
		cancel()
		if err == nil {
			if text, ok := raw.(string); ok && json.Unmarshal([]byte(text), &snap) == nil {
				if staleMarker != "" && snap.NavMarker == staleMarker {
					// 旧文档尚未卸载，继续等待新页面真正提交
				} else if snap.Challenge {
					if !interactive {
						return snap, shown, nil
					}
					if !shown {
						shown = true
						deadline = time.Now().Add(180 * time.Second)
						mygo.RunOnMain(func() {
							win.SetTitle("AniBT Publish - 请完成末日动漫人机验证")
							win.Show()
							win.Focus()
						})
					}
				} else if snap.Ready == "complete" && snap.Href != "" && snap.Href != "about:blank" && (snap.HasLoginForm || (needTable && snap.HasTable) || (!needTable && snap.LoggedIn) || (snap.LoggedIn && snap.HTML != "")) {
					if shown {
						mygo.RunOnMain(func() { win.Hide() })
					}
					return snap, shown, nil
				}
			}
		}
		select {
		case <-ctx.Done():
			return snap, shown, ctx.Err()
		case <-closed:
			return snap, shown, errors.New("已取消末日动漫验证窗口")
		case <-time.After(350 * time.Millisecond):
		}
	}
}

func openAcgnxWindow(ctx context.Context, jar *browserJar, site, firstURL string) (*mygo.Window, *mygo.Page, chan struct{}, error) {
	closed := make(chan struct{})
	var win *mygo.Window
	var page *mygo.Page
	mygo.RunOnMain(func() {
		win = mygo.NewWindow(mygo.WindowOptions{
			Title:     "AniBT Publish",
			Parent:    mygo.CallerWindow(ctx),
			Hidden:    true,
			Width:     980,
			Height:    760,
			MinWidth:  720,
			MinHeight: 560,
			URL:       firstURL,
			Page:      mygo.PageOptions{Session: jar.session, Untrusted: true},
		})
		page = win.Page()
		allowed := func(raw string) bool {
			target, err := url.Parse(raw)
			if err != nil || target.Scheme != "https" {
				return false
			}
			host := target.Hostname()
			return belongs(host, jar.domain) || belongs(host, "challenges.cloudflare.com")
		}
		page.OnWillNavigate(func(event *mygo.NavigateEvent) {
			if !allowed(event.URL) {
				event.PreventDefault()
			}
		})
		page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
			if allowed(req.URL) {
				page.LoadURL(req.URL)
			}
			return nil
		})
		win.OnClosed(func() { close(closed) })
	})
	if win == nil || page == nil {
		return nil, nil, nil, errors.New("无法创建末日动漫会话窗口")
	}
	return win, page, closed, nil
}

func (network *Network) AcgnxWebList(ctx context.Context, group, site string, paths []string, interactive bool) (AcgnxWebResult, error) {
	if network.offline {
		return AcgnxWebResult{}, errors.New("offline test")
	}
	if site != "acgnxAsia" && site != "acgnxGlobal" {
		return AcgnxWebResult{}, errors.New("无效的末日动漫站点")
	}
	if len(paths) == 0 {
		return AcgnxWebResult{}, errors.New("缺少请求路径")
	}
	validated := make([]string, 0, len(paths))
	for _, raw := range paths {
		clean, err := validateAcgnxPath(raw)
		if err != nil {
			return AcgnxWebResult{}, err
		}
		validated = append(validated, clean)
	}
	jar, err := accountJar(group, site)
	if err != nil {
		return AcgnxWebResult{}, err
	}
	win, page, closed, err := openAcgnxWindow(ctx, jar, site, sites[site]+validated[0])
	if err != nil {
		return AcgnxWebResult{}, err
	}
	defer func() {
		select {
		case <-closed:
		default:
			win.Close()
		}
	}()

	var result AcgnxWebResult
	for index, path := range validated {
		staleMarker := ""
		if index > 0 {
			select {
			case <-ctx.Done():
				return result, ctx.Err()
			case <-closed:
				result.Error = "已取消末日动漫验证窗口"
				return result, nil
			case <-time.After(350 * time.Millisecond):
			}
			staleMarker = "nav-" + strconv.Itoa(index)
			markCtx, markCancel := context.WithTimeout(ctx, 2*time.Second)
			_, _ = page.EvalContext(markCtx, "window.__abpNavMarker="+strconv.Quote(staleMarker))
			markCancel()
			mygo.RunOnMain(func() { _ = page.LoadURL(sites[site] + path) })
		}
		needTable := strings.Contains(path, "o=data")
		snap, _, waitErr := waitAcgnxSettled(ctx, win, page, closed, interactive, needTable, staleMarker)
		if waitErr != nil {
			result.Error = waitErr.Error()
			return result, nil
		}
		if snap.Challenge {
			result.NeedsVerification = true
			result.Error = "末日动漫需要完成人机验证，请手动刷新或在站点账号中重新打开网页登录"
			return result, nil
		}
		if snap.HasLoginForm || !snap.LoggedIn {
			result.NeedsLogin = true
			result.LoggedIn = false
			result.Error = "末日动漫登录已失效，请在站点账号中重新完成网页登录"
			return result, nil
		}
		result.LoggedIn = true
		result.Pages = append(result.Pages, AcgnxWebPage{
			Path:     path,
			URL:      snap.Href,
			HTML:     snap.HTML,
			LoggedIn: snap.LoggedIn,
		})
	}
	mygo.RunOnMain(func() { result.UserAgent = strings.TrimSpace(page.UserAgent()) })
	result.OK = true
	return result, nil
}

func (network *Network) AcgnxWebDelete(ctx context.Context, group, site, path, infoHash, remoteId string) (AcgnxWebResult, error) {
	if network.offline {
		return AcgnxWebResult{}, errors.New("offline test")
	}
	if site != "acgnxAsia" && site != "acgnxGlobal" {
		return AcgnxWebResult{}, errors.New("无效的末日动漫站点")
	}
	cleanPath, err := validateAcgnxPath(path)
	if err != nil {
		return AcgnxWebResult{}, err
	}
	hash := strings.ToLower(strings.TrimSpace(infoHash))
	id := strings.TrimSpace(remoteId)
	if hash != "" && !hex40Pattern.MatchString(hash) {
		return AcgnxWebResult{}, errors.New("无效的种子哈希")
	}
	if id != "" && !digitsPattern.MatchString(id) && !hex40Pattern.MatchString(id) {
		return AcgnxWebResult{}, errors.New("无效的资源 ID")
	}
	if hash == "" && id == "" {
		return AcgnxWebResult{}, errors.New("缺少要删除的资源标识")
	}
	jar, err := accountJar(group, site)
	if err != nil {
		return AcgnxWebResult{}, err
	}
	win, page, closed, err := openAcgnxWindow(ctx, jar, site, sites[site]+cleanPath)
	if err != nil {
		return AcgnxWebResult{}, err
	}
	defer func() {
		select {
		case <-closed:
		default:
			win.Close()
		}
	}()

	var result AcgnxWebResult
	snap, _, waitErr := waitAcgnxSettled(ctx, win, page, closed, true, true, "")
	if waitErr != nil {
		result.Error = waitErr.Error()
		return result, nil
	}
	if snap.Challenge {
		result.NeedsVerification = true
		result.Error = "末日动漫需要完成人机验证"
		return result, nil
	}
	if snap.HasLoginForm || !snap.LoggedIn {
		result.NeedsLogin = true
		result.Error = "末日动漫登录已失效，请在站点账号中重新完成网页登录"
		return result, nil
	}

	hashJSON, _ := json.Marshal(hash)
	idJSON, _ := json.Marshal(id)
	triggerScript := `(() => {
		const targetHash = ` + string(hashJSON) + `;
		const targetId = ` + string(idJSON) + `;
		const form = document.querySelector('form[name="form1"]') || document.querySelector('form');
		if (!form) return JSON.stringify({ status: 'no_form' });
		const rows = Array.from(form.querySelectorAll('table.list_style tbody tr'));
		let matchedRow = null;
		for (const row of rows) {
			const html = row.innerHTML || '';
			const hashHit = targetHash && new RegExp('show-' + targetHash + '\\.html', 'i').test(html);
			const idHit = targetId && new RegExp('act=edit&(?:amp;)?id=' + targetId + '(?:\\D|$)', 'i').test(html);
			if (hashHit || idHit) {
				matchedRow = row;
				break;
			}
		}
		if (!matchedRow) return JSON.stringify({ status: 'not_found' });
		const boxes = Array.from(form.querySelectorAll('input[type="checkbox"][name="data_id[]"]'));
		for (const box of boxes) box.checked = false;
		const targetBox = matchedRow.querySelector('input[type="checkbox"][name="data_id[]"]');
		if (!targetBox) return JSON.stringify({ status: 'no_checkbox' });
		targetBox.checked = true;
		const checked = boxes.filter(b => b.checked);
		if (checked.length !== 1) return JSON.stringify({ status: 'bad_selection' });
		const select = form.querySelector('select[name="operate"]');
		if (!select) return JSON.stringify({ status: 'no_operate' });
		window.__abpDeleteMarker = 'submitted';
		window.confirm = () => true;
		window.alert = () => {};
		select.value = 'delete';
		if (typeof window.executeOperate === 'function') {
			window.executeOperate();
		} else {
			select.dispatchEvent(new Event('change', { bubbles: true }));
		}
		return JSON.stringify({ status: 'submitted' });
	})()`

	evalCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	rawTrigger, err := page.EvalContext(evalCtx, triggerScript)
	cancel()
	if err != nil {
		result.Error = err.Error()
		return result, nil
	}
	var trigger struct {
		Status string `json:"status"`
	}
	if text, ok := rawTrigger.(string); !ok || json.Unmarshal([]byte(text), &trigger) != nil {
		result.Error = "触发末日动漫删除失败"
		return result, nil
	}
	switch trigger.Status {
	case "not_found":
		result.NotFound = true
		result.Error = "当前列表页未找到该种子"
		return result, nil
	case "submitted":
	default:
		result.Error = "末日动漫页面删除控件不可用（" + trigger.Status + "）"
		return result, nil
	}

	verifyScript := `(() => {
		const targetHash = ` + string(hashJSON) + `;
		const targetId = ` + string(idJSON) + `;
		const stillSameDoc = window.__abpDeleteMarker === 'submitted';
		const rows = Array.from(document.querySelectorAll('table.list_style tbody tr'));
		const exists = rows.some(row => {
			const html = row.innerHTML || '';
			return (targetHash && new RegExp('show-' + targetHash + '\\.html', 'i').test(html))
				|| (targetId && new RegExp('act=edit&(?:amp;)?id=' + targetId + '(?:\\D|$)', 'i').test(html));
		});
		const title = document.title || '';
		const text = document.body ? (document.body.innerText || '') : '';
		const challenge = /Just a moment|请稍候|請稍候/i.test(title)
			|| /ALTCHA Sentinel|Your request has been blocked|正在进行安全验证|正在進行安全驗證/i.test(text);
		return JSON.stringify({ ready: document.readyState, stillSameDoc, exists, hasTable: !!document.querySelector('table.list_style'), challenge });
	})()`

	deadline := time.Now().Add(30 * time.Second)
	shown := false
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			result.Error = ctx.Err().Error()
			return result, nil
		case <-closed:
			result.Error = "已取消末日动漫删除窗口"
			return result, nil
		case <-time.After(450 * time.Millisecond):
		}
		checkCtx, checkCancel := context.WithTimeout(ctx, 4*time.Second)
		rawCheck, evalErr := page.EvalContext(checkCtx, verifyScript)
		checkCancel()
		if evalErr != nil {
			continue
		}
		var state struct {
			Ready        string `json:"ready"`
			StillSameDoc bool   `json:"stillSameDoc"`
			Exists       bool   `json:"exists"`
			HasTable     bool   `json:"hasTable"`
			Challenge    bool   `json:"challenge"`
		}
		text, ok := rawCheck.(string)
		if !ok || json.Unmarshal([]byte(text), &state) != nil {
			continue
		}
		if state.Challenge {
			if !shown {
				shown = true
				deadline = time.Now().Add(180 * time.Second)
				mygo.RunOnMain(func() {
					win.SetTitle("AniBT Publish - 请完成末日动漫人机验证")
					win.Show()
					win.Focus()
				})
			}
			continue
		}
		if !state.StillSameDoc && state.Ready == "complete" {
			if state.HasTable && state.Exists {
				result.Error = "末日动漫删除请求已提交，但条目仍存在于列表中"
				return result, nil
			}
			mygo.RunOnMain(func() { result.UserAgent = strings.TrimSpace(page.UserAgent()) })
			result.OK = true
			result.LoggedIn = true
			return result, nil
		}
		if state.StillSameDoc && state.HasTable && !state.Exists {
			mygo.RunOnMain(func() { result.UserAgent = strings.TrimSpace(page.UserAgent()) })
			result.OK = true
			result.LoggedIn = true
			return result, nil
		}
	}
	result.Error = "等待末日动漫删除结果超时"
	return result, nil
}

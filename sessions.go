package main

import (
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

type Cookie struct {
	Name       string  `json:"name"`
	Value      string  `json:"value"`
	Domain     string  `json:"domain"`
	Path       string  `json:"path"`
	Secure     bool    `json:"secure"`
	HTTPOnly   bool    `json:"httpOnly"`
	Expiration float64 `json:"expirationDate,omitzero"`
	SameSite   string  `json:"sameSite,omitempty"`
}

type Account struct {
	Username      string   `json:"username"`
	Password      string   `json:"password"`
	UserAgent     string   `json:"userAgent"`
	Cookies       []Cookie `json:"cookies"`
	Key           string   `json:"apiKey,omitempty"`
	Token         string   `json:"apiToken,omitempty"`
	APIURL        string   `json:"apiUrl,omitempty"`
	UID           string   `json:"uid,omitempty"`
	Anonymous     bool     `json:"anonymous,omitzero"`
	Team          bool     `json:"publishAsTeam,omitzero"`
	SubtitleGroup *int     `json:"subtitleGroupId,omitempty"`
	PublishGroup  *int     `json:"publishGroupId,omitempty"`
}

func (account Account) agent() string {
	if account.UserAgent != "" {
		return account.UserAgent
	}
	return defaultUA
}

func (account Account) basic() string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(account.Username+":"+account.Password))
}

type browserJar struct {
	session   *mygo.Session
	domain    string
	dedicated bool
}

func accountJar(group, site string) (*browserJar, error) {
	if site == "anibt" {
		return &browserJar{mygo.NewSession("abp-anibt-web"), "anibt.net", true}, nil
	}
	switch site {
	case "dmhy":
		return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group)))), "dmhy.org", false}, nil
	case "bangumiMoe":
		return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group)))), "bangumi.moe", false}, nil
	case "mikan":
		return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group+":mikan")))), "mikanani.me", true}, nil
	case "nyaa":
		return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group+":nyaa")))), "nyaa.si", true}, nil
	case "acgnxAsia":
		return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group+":acgnxAsia")))), "acgnx.se", true}, nil
	case "acgnxGlobal":
		return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group+":acgnxGlobal")))), "acgnx.se", true}, nil
	default:
		return nil, errors.New("该站点不使用 Cookie 登录")
	}
}

func belongs(host, domain string) bool {
	host = strings.TrimPrefix(strings.ToLower(host), ".")
	return host == domain || strings.HasSuffix(host, "."+domain)
}

func (jar *browserJar) Cookies(target *url.URL) []*http.Cookie {
	if !belongs(target.Hostname(), jar.domain) {
		return nil
	}
	list, _ := jar.session.Cookies.List(mygo.CookieFilter{URL: target.String()})
	var cookies []*http.Cookie
	for _, item := range list {
		if !strings.HasPrefix(item.Domain, ".") && item.Domain != target.Hostname() {
			continue
		}
		cookies = append(cookies, &http.Cookie{Name: item.Name, Value: item.Value})
	}
	return cookies
}

func (jar *browserJar) SetCookies(target *url.URL, cookies []*http.Cookie) {
	for _, item := range cookies {
		host := target.Hostname()
		if item.Domain != "" {
			domain := strings.TrimPrefix(strings.ToLower(item.Domain), ".")
			if !belongs(host, domain) {
				continue
			}
			host = "." + domain
		}
		if !belongs(host, jar.domain) {
			continue
		}
		path := item.Path
		if !strings.HasPrefix(path, "/") {
			path = target.Path[:max(0, strings.LastIndex(target.Path, "/"))]
			if path == "" {
				path = "/"
			}
		}
		cookie := mygo.Cookie{Name: item.Name, Value: item.Value, Domain: host, Path: path, Secure: item.Secure, HTTPOnly: item.HttpOnly, Expires: item.Expires}
		if item.MaxAge > 0 {
			cookie.Expires = time.Now().Add(time.Duration(item.MaxAge) * time.Second)
		}
		if item.MaxAge < 0 || (!cookie.Expires.IsZero() && cookie.Expires.Before(time.Now())) {
			jar.session.Cookies.Delete(cookie)
			continue
		}
		if item.SameSite == http.SameSiteNoneMode {
			cookie.SameSite = mygo.CookieSameSiteNone
		}
		if item.SameSite == http.SameSiteStrictMode {
			cookie.SameSite = mygo.CookieSameSiteStrict
		}
		jar.session.Cookies.Set(cookie)
	}
}

func (jar *browserJar) list() ([]Cookie, error) {
	list, err := jar.session.Cookies.List(mygo.CookieFilter{Domain: jar.domain})
	if err != nil {
		return nil, err
	}
	out := make([]Cookie, 0, len(list))
	for _, item := range list {
		cookie := Cookie{Name: item.Name, Value: item.Value, Domain: item.Domain, Path: item.Path, Secure: item.Secure, HTTPOnly: item.HTTPOnly, SameSite: string(item.SameSite)}
		if !item.Expires.IsZero() {
			cookie.Expiration = float64(item.Expires.Unix())
		}
		if cookie.SameSite == "none" {
			cookie.SameSite = "no_restriction"
		}
		out = append(out, cookie)
	}
	return out, nil
}

func (jar *browserJar) clearCookies() error {
	// ARM64 WebView2 的 ClearBrowsingData 可能失效或卡住，改用 DeleteAllCookies。
	// https://github.com/MicrosoftEdge/WebView2Feedback/issues/5769
	if runtime.GOOS == "windows" && runtime.GOARCH == "arm64" {
		return jar.session.Cookies.Clear()
	}
	if err := jar.session.ClearData(mygo.SiteDataCookies); err == nil {
		return nil
	}
	return jar.session.Cookies.Clear()
}

func (jar *browserJar) setCookies(list []mygo.Cookie) error {
	for _, cookie := range list {
		if err := jar.session.Cookies.Set(cookie); err != nil &&
			!strings.HasPrefix(err.Error(), "mygo: cookies: invalid ") &&
			!strings.Contains(err.Error(), "the engine did not keep the cookie") {
			return err
		}
	}
	return nil
}

func (jar *browserJar) seed(values []Cookie) error {
	// 独立站点会话清空时直接走引擎整库清理，避免 WebView2 的 DeleteCookiesWithDomainAndPath
	// 无法删除 Cloudflare 分区（CHIPS）Cookie 导致 "the cookie is still there"。
	if jar.dedicated && len(values) == 0 {
		return jar.clearCookies()
	}
	current, err := jar.session.Cookies.List(mygo.CookieFilter{Domain: jar.domain})
	if err != nil {
		return err
	}
	type identity struct{ name, host, path string }
	allDesired := map[identity]mygo.Cookie{}
	desired := map[identity]mygo.Cookie{}
	for _, item := range values {
		if item.Name == "" || !belongs(item.Domain, jar.domain) {
			continue
		}
		cookie := mygo.Cookie{Name: item.Name, Value: item.Value, Domain: item.Domain, Path: item.Path, Secure: item.Secure, HTTPOnly: item.HTTPOnly}
		if cookie.Path == "" {
			cookie.Path = "/"
		}
		if item.Expiration != 0 {
			cookie.Expires = time.Unix(int64(item.Expiration), 0)
			if cookie.Expires.Before(time.Now()) {
				continue
			}
		}
		switch item.SameSite {
		case "no_restriction":
			cookie.SameSite = mygo.CookieSameSiteNone
		case "strict":
			cookie.SameSite = mygo.CookieSameSiteStrict
		default:
			cookie.SameSite = mygo.CookieSameSiteLax
		}
		key := identity{item.Name, item.Domain, cookie.Path}
		allDesired[key] = cookie
		desired[key] = cookie
	}
	var obsolete []mygo.Cookie
	for _, old := range current {
		key := identity{old.Name, old.Domain, old.Path}
		if next, ok := desired[key]; !ok {
			obsolete = append(obsolete, old)
		} else if old.Value == next.Value && old.Expires.Equal(next.Expires) && old.Secure == next.Secure && old.HTTPOnly == next.HTTPOnly && old.SameSite == next.SameSite {
			delete(desired, key)
		}
	}
	toSet := make([]mygo.Cookie, 0, len(desired))
	for _, cookie := range desired {
		toSet = append(toSet, cookie)
	}
	if err := jar.setCookies(toSet); err != nil {
		return err
	}
	var stuck bool
	for _, old := range obsolete {
		if err := jar.session.Cookies.Delete(old); err != nil {
			if strings.Contains(err.Error(), "the cookie is still there") {
				stuck = true
				break
			}
			return err
		}
	}
	if !stuck {
		return nil
	}
	// WebView2 对分区 Cookie 单条删除可能失败，回退为整库清理并回写需要保留的 Cookie。
	var preserved []mygo.Cookie
	if !jar.dedicated {
		if all, listErr := jar.session.Cookies.List(mygo.CookieFilter{}); listErr == nil {
			for _, existing := range all {
				if !belongs(existing.Domain, jar.domain) {
					preserved = append(preserved, existing)
				}
			}
		}
	}
	if err := jar.clearCookies(); err != nil {
		return err
	}
	for _, cookie := range allDesired {
		preserved = append(preserved, cookie)
	}
	return jar.setCookies(preserved)
}

func (network *Network) Seed(ctx context.Context, group, site string, values []Cookie) error {
	jar, err := accountJar(group, site)
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		mygo.RunOnMain(func() {
			if network.profiles == nil {
				network.profiles = make(map[*mygo.Session]*mygo.WebView)
			}
			if network.profiles[jar.session] == nil {
				win := mygo.CallerWindow(ctx)
				network.profiles[jar.session], err = win.NewWebView(mygo.WebViewOptions{Page: mygo.PageOptions{Session: jar.session, Untrusted: true}})
				if err == nil {
					win.OnClosed(func() { delete(network.profiles, jar.session) })
				}
			}
		})
		if err != nil {
			return err
		}
	}
	return jar.seed(values)
}

func (network *Network) Cookies(group, site string) ([]Cookie, error) {
	jar, err := accountJar(group, site)
	if err != nil {
		return nil, err
	}
	return jar.list()
}

func (network *Network) Locale(value string) error {
	jar, _ := accountJar("", "anibt")
	locale := map[string]string{"zh-CN": "zh", "zh-TW": "zh-Hant", "en": "en"}[value]
	if locale == "" {
		return errors.New("无效的语言")
	}
	old, err := jar.session.Cookies.List(mygo.CookieFilter{Name: "PARAGLIDE_LOCALE", Domain: jar.domain})
	if err != nil {
		return err
	}
	if len(old) == 1 && old[0].Domain == jar.domain && old[0].Path == "/" && old[0].Value == locale {
		return nil
	}
	for _, item := range old {
		if err := jar.session.Cookies.Delete(item); err != nil {
			return err
		}
	}
	return jar.session.Cookies.Set(mygo.Cookie{Domain: jar.domain, Name: "PARAGLIDE_LOCALE", Value: locale, Secure: true, Path: "/", SameSite: mygo.CookieSameSiteLax, Expires: time.Now().Add(400 * 24 * time.Hour)})
}

func (network *Network) Logout(ctx context.Context, all bool) error {
	jar, _ := accountJar("", "anibt")
	if all {
		return jar.session.ClearData(mygo.SiteDataAll)
	}
	call := request{address: anibt + "/api/auth/sign-out", headers: map[string]string{"Origin": anibt}, jar: jar, timeout: 15 * time.Second}
	if err := call.postJSON(Document{}); err != nil {
		return err
	}
	response, err := network.send(ctx, call)
	if err != nil {
		return err
	}
	if response.Status/100 != 2 {
		return fmt.Errorf("退出失败（HTTP %d），可使用清除 Cookie 在本机退出", response.Status)
	}
	return jar.clearCookies()
}

func (network *Network) SessionRequest(ctx context.Context, group, site, action string, account Account, value string) (Reply, error) {
	call := request{method: "GET", headers: map[string]string{"User-Agent": account.agent()}, timeout: 20 * time.Second}
	if site == "nyaa" && action == "check" {
		call.address = sites[site] + "/api/upload"
		call.headers["Authorization"] = account.basic()
		if err := call.form(url.Values{"torrent_data": {"{}"}}, "", Torrent{}); err != nil {
			return Reply{}, err
		}
		return network.send(ctx, call)
	}
	jar, err := accountJar(group, site)
	if err != nil {
		return Reply{}, err
	}
	call.jar = jar
	switch site + "/" + action {
	case "anibt/check":
		call.address = anibt + "/api/auth/get-session"
	case "anibt/groups":
		call.address = anibt + "/groups"
	case "dmhy/captcha":
		call.address = "https://www.dmhy.org/common/generate-captcha?code=" + strconv.FormatInt(time.Now().UnixMilli(), 10)
	case "dmhy/login":
		call.address = "https://www.dmhy.org/user/login"
		err = call.form(url.Values{"goto": {"https://www.dmhy.org/"}, "email": {strings.TrimSpace(account.Username)}, "password": {account.Password}, "login_node": {"0"}, "cookietime": {"315360000"}, "captcha_code": {strings.TrimSpace(value)}}, "", Torrent{})
	case "dmhy/page":
		target, parseErr := url.Parse(value)
		if parseErr != nil || !dmhyHost(target.Host) || target.Scheme != "https" || !strings.HasPrefix(target.Path, "/topics/") {
			return Reply{}, errors.New("无效的动漫花园地址")
		}
		call.address = value
	case "dmhy/check":
		call.address = "https://www.dmhy.org/user"
		call.noRedirect = true
	case "bangumiMoe/login":
		call.address = sites[site] + "/api/user/signin"
		err = call.postJSON(Document{"username": strings.TrimSpace(account.Username), "password": fmt.Sprintf("%x", md5.Sum([]byte(account.Password)))})
	case "bangumiMoe/check":
		call.address = sites[site] + "/api/team/myteam"
	case "mikan/loginPage":
		call.address = sites["mikan"] + "/Account/Login"
	case "mikan/login":
		call.address = sites["mikan"] + "/Account/Login"
		call.method = "POST"
		call.noRedirect = true
		call.headers["Content-Type"] = "application/x-www-form-urlencoded"
		call.headers["Origin"] = sites["mikan"]
		call.headers["Referer"] = sites["mikan"] + "/Account/Login"
		form := url.Values{
			"UserName":                   {strings.TrimSpace(account.Username)},
			"Password":                   {account.Password},
			"RememberMe":                 {"true"},
			"__RequestVerificationToken": {strings.TrimSpace(value)},
		}
		call.body = []byte(form.Encode())
	case "mikan/check":
		call.address = sites["mikan"] + "/Home/ManagePublish"
		call.noRedirect = true
	case "nyaa/webCheck":
		call.address = sites["nyaa"] + "/profile"
		call.noRedirect = true
	default:
		return Reply{}, errors.New("未知的登录操作")
	}
	if err != nil {
		return Reply{}, err
	}
	return network.send(ctx, call)
}

type ManualLoginResult struct {
	UserAgent string `json:"userAgent"`
	Verified  bool   `json:"verified"`
}

func manualLoginPrefillScript(site, username, password string) string {
	trimmedUser := strings.TrimSpace(username)
	if site == "acgnxAsia" || site == "acgnxGlobal" {
		trimmedUser = strings.ToLower(trimmedUser)
	}
	userJSON, _ := json.Marshal(trimmedUser)
	passJSON, _ := json.Marshal(password)
	return `(() => {
		const user = ` + string(userJSON) + `;
		const pass = ` + string(passJSON) + `;
		if (!user && !pass) return false;
		const pwd = document.querySelector('form input[type="password"]');
		const form = pwd ? pwd.closest('form') : null;
		if (!pwd || !form) return false;
		if (form.dataset.abpPrefilled === '1') return true;
		const setVal = (el, val) => {
			if (!el || !val || el.value) return;
			const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
			if (desc && desc.set) desc.set.call(el, val);
			else el.value = val;
			el.dispatchEvent(new Event('input', { bubbles: true }));
			el.dispatchEvent(new Event('change', { bubbles: true }));
		};
		const candidates = Array.from(form.querySelectorAll('input')).filter(el => {
			const t = (el.type || 'text').toLowerCase();
			return (t === 'text' || t === 'email') && !el.disabled && !el.readOnly && el.offsetParent !== null;
		});
		const userInput = form.querySelector('input[name="email" i], input[name="username" i], input[name="UserName" i], input[type="email"]') || candidates[0];
		setVal(userInput, user);
		setVal(pwd, pass);
		const selects = Array.from(form.querySelectorAll('select'));
		for (const sel of selects) {
			const permanent = Array.from(sel.options).find(opt => /永久|forever|never/i.test(opt.textContent || ''));
			if (permanent && sel.value !== permanent.value) {
				sel.value = permanent.value;
				sel.dispatchEvent(new Event('change', { bubbles: true }));
			}
		}
		const remember = form.querySelector('input[type="checkbox"][name="RememberMe" i]');
		if (remember && !remember.checked) remember.checked = true;
		form.dataset.abpPrefilled = '1';
		return true;
	})()`
}

func manualLoginDetectScript(site string) string {
	switch site {
	case "acgnxAsia", "acgnxGlobal":
		return `(() => document.readyState === 'complete' && !/[?&]o=login\b/i.test(location.search) && !!document.querySelector('a[href*="act=logout"]'))()`
	case "nyaa":
		return `(() => document.readyState === 'complete' && !/^\/login\b/i.test(location.pathname) && !!document.querySelector('a[href="/logout"]'))()`
	case "mikan":
		return `(() => document.readyState === 'complete' && !/\/Account\/Login\b/i.test(location.pathname) && !!document.querySelector('form[action="/Account/Logout"], a[href="/Account/Manage"]'))()`
	case "dmhy":
		return `(() => document.readyState === 'complete' && !/\/user\/login\b/i.test(location.pathname) && !!document.querySelector('a[href*="/user/logout"]'))()`
	case "bangumiMoe":
		return `(() => document.readyState === 'complete' && !!document.querySelector('a[ng-click*="signout"]'))()`
	default:
		return `(() => false)()`
	}
}

func (network *Network) ManualLogin(ctx context.Context, group, site, username, password string) (ManualLoginResult, error) {
	if network.offline {
		return ManualLoginResult{}, errors.New("offline test")
	}
	address := map[string]string{
		"dmhy":        "https://www.dmhy.org/user",
		"bangumiMoe":  "https://bangumi.moe",
		"mikan":       "https://mikanani.me/Account/Login",
		"nyaa":        "https://nyaa.si/login",
		"acgnxAsia":   "https://share.acgnx.se/user.php?o=login",
		"acgnxGlobal": "https://www.acgnx.se/user.php?o=login",
	}[site]
	if address == "" {
		return ManualLoginResult{}, errors.New("该站点不支持网页登录")
	}
	jar, err := accountJar(group, site)
	if err != nil {
		return ManualLoginResult{}, err
	}
	closed := make(chan struct{})
	var win *mygo.Window
	var page *mygo.Page
	var agent string
	var verified bool
	mygo.RunOnMain(func() {
		win = mygo.NewWindow(mygo.WindowOptions{Title: "AniBT Publish", Parent: mygo.CallerWindow(ctx), Modal: true, Width: 980, Height: 760, MinWidth: 720, MinHeight: 560, URL: address, Page: mygo.PageOptions{Session: jar.session, Untrusted: true}})
		page = win.Page()
		allowed := func(raw string) bool {
			target, err := url.Parse(raw)
			if err != nil || target.Scheme != "https" {
				return false
			}
			host := target.Hostname()
			if belongs(host, jar.domain) || belongs(host, "challenges.cloudflare.com") {
				return true
			}
			return site == "mikan" && belongs(host, "mikanime.tv")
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
		win.OnClose(func(*mygo.CloseEvent) { agent = strings.TrimSpace(page.UserAgent()) })
		win.OnClosed(func() { close(closed) })
	})
	if win == nil || page == nil {
		return ManualLoginResult{}, errors.New("无法打开网页登录窗口")
	}

	prefill := manualLoginPrefillScript(site, username, password)
	detect := manualLoginDetectScript(site)
	hasCreds := strings.TrimSpace(username) != "" || password != ""

	ticker := time.NewTicker(400 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			win.Close()
			return ManualLoginResult{}, ctx.Err()
		case <-closed:
			return ManualLoginResult{UserAgent: agent, Verified: verified}, nil
		case <-ticker.C:
			var currentURL string
			mygo.RunOnMain(func() {
				if page != nil {
					currentURL = page.URL()
				}
			})
			parsed, parseErr := url.Parse(currentURL)
			if parseErr != nil || parsed.Scheme != "https" || !belongs(parsed.Hostname(), jar.domain) {
				continue
			}
			if hasCreds {
				evalCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
				_, _ = page.EvalContext(evalCtx, prefill)
				cancel()
			}
			detectCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			raw, evalErr := page.EvalContext(detectCtx, detect)
			cancel()
			if evalErr == nil {
				if ok, isBool := raw.(bool); isBool && ok {
					verified = true
					// 稍等片刻确保 WebView2 将 Set-Cookie 写入会话存储后再关闭窗口
					time.Sleep(500 * time.Millisecond)
					mygo.RunOnMain(func() {
						if page != nil {
							agent = strings.TrimSpace(page.UserAgent())
						}
					})
					win.Close()
				}
			}
		}
	}
}

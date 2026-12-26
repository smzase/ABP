package main

import (
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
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
	session *mygo.Session
	domain  string
}

func accountJar(group, site string) (*browserJar, error) {
	if site == "anibt" {
		return &browserJar{mygo.NewSession("abp-anibt-web"), "anibt.net"}, nil
	}
	domain := map[string]string{"dmhy": "dmhy.org", "bangumiMoe": "bangumi.moe"}[site]
	if domain == "" {
		return nil, errors.New("该站点不使用 Cookie 登录")
	}
	return &browserJar{mygo.NewSession(fmt.Sprintf("abp-account-%x", sha256.Sum256([]byte(group)))), domain}, nil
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

func (jar *browserJar) seed(values []Cookie) error {
	current, err := jar.session.Cookies.List(mygo.CookieFilter{Domain: jar.domain})
	if err != nil {
		return err
	}
	type identity struct{ name, host, path string }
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
		desired[identity{item.Name, item.Domain, cookie.Path}] = cookie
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
	for _, cookie := range desired {
		if err := jar.session.Cookies.Set(cookie); err != nil && !strings.HasPrefix(err.Error(), "mygo: cookies: invalid ") {
			return err
		}
	}
	for _, old := range obsolete {
		if err := jar.session.Cookies.Delete(old); err != nil {
			return err
		}
	}
	return nil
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
	return jar.session.ClearData(mygo.SiteDataCookies)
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
	default:
		return Reply{}, errors.New("未知的登录操作")
	}
	if err != nil {
		return Reply{}, err
	}
	return network.send(ctx, call)
}

func (network *Network) ManualLogin(ctx context.Context, group, site string) (string, error) {
	if network.offline {
		return "", errors.New("offline test")
	}
	address := map[string]string{"dmhy": "https://www.dmhy.org/user", "bangumiMoe": "https://bangumi.moe"}[site]
	if address == "" {
		return "", errors.New("该站点不支持网页登录")
	}
	jar, err := accountJar(group, site)
	if err != nil {
		return "", err
	}
	done := make(chan string, 1)
	mygo.RunOnMain(func() {
		win := mygo.NewWindow(mygo.WindowOptions{Title: "AniBT Publish", Parent: mygo.CallerWindow(ctx), Modal: true, Width: 980, Height: 760, MinWidth: 720, MinHeight: 560, URL: address, Page: mygo.PageOptions{Session: jar.session, Untrusted: true}})
		page := win.Page()
		allowed := func(raw string) bool {
			target, err := url.Parse(raw)
			return err == nil && target.Scheme == "https" && belongs(target.Hostname(), jar.domain)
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
		var agent string
		win.OnClose(func(*mygo.CloseEvent) { agent = page.UserAgent() })
		win.OnClosed(func() { done <- agent })
	})
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case agent := <-done:
		return agent, nil
	}
}

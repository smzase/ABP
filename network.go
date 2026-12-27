package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
)

const anibt = "https://anibt.net"
const defaultUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

type Proxy struct {
	Mode     string `json:"mode"`
	Type     string `json:"type"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
}

type Network struct {
	mu        sync.Mutex
	proxy     Proxy
	transport http.RoundTripper
	offline   bool
	profiles  map[*mygo.Session]*mygo.WebView
}

func (network *Network) Apply(proxy Proxy) {
	network.mu.Lock()
	defer network.mu.Unlock()
	if network.transport != nil && network.proxy == proxy {
		return
	}
	if old, ok := network.transport.(*http.Transport); ok {
		old.CloseIdleConnections()
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = netproxy.Proxy
	switch proxy.Mode {
	case "direct":
		transport.Proxy = nil
	case "custom":
		endpoint := &url.URL{Scheme: strings.ToLower(proxy.Type), Host: net.JoinHostPort(strings.Trim(proxy.Host, "[]"), strconv.Itoa(proxy.Port))}
		if proxy.Username != "" {
			endpoint.User = url.UserPassword(proxy.Username, proxy.Password)
		}
		transport.Proxy = http.ProxyURL(endpoint)
	}
	network.transport, network.proxy = transport, proxy
}

type Reply struct {
	Status      int    `json:"status"`
	URL         string `json:"url"`
	Text        string `json:"text"`
	ContentType string `json:"contentType"`
}

type request struct {
	method, address string
	headers         map[string]string
	body            []byte
	jar             http.CookieJar
	timeout         time.Duration
	noRedirect      bool
}

func (network *Network) send(ctx context.Context, call request) (Reply, error) {
	if network.offline {
		return Reply{}, errors.New("offline test")
	}
	network.mu.Lock()
	transport := network.transport
	network.mu.Unlock()
	if call.timeout == 0 {
		call.timeout = 90 * time.Second
	}
	var body io.Reader
	if len(call.body) > 0 {
		body = bytes.NewReader(call.body)
	}
	req, err := http.NewRequestWithContext(ctx, call.method, call.address, body)
	if err != nil {
		return Reply{}, errors.New("无效的请求地址")
	}
	if req.URL.Scheme != "https" && req.URL.Scheme != "http" {
		return Reply{}, errors.New("无效的请求协议")
	}
	req.Header.Set("User-Agent", defaultUA)
	for key, value := range call.headers {
		if value != "" {
			req.Header.Set(key, value)
		}
	}
	client := http.Client{Transport: transport, Timeout: call.timeout, Jar: call.jar, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		if call.noRedirect {
			return http.ErrUseLastResponse
		}
		if len(via) >= 10 {
			return errors.New("重定向次数过多")
		}
		if next.URL.Scheme != req.URL.Scheme || next.URL.Host != req.URL.Host {
			if call.method != "GET" || !dmhyHost(req.URL.Host) || !dmhyHost(next.URL.Host) || next.URL.Scheme != "https" {
				return http.ErrUseLastResponse
			}
			next.Header.Del("Cookie")
		}
		return nil
	}}
	response, err := client.Do(req)
	if err != nil {
		var failure *url.Error
		if errors.As(err, &failure) {
			err = failure.Err
		}
		return Reply{}, err
	}
	defer response.Body.Close()
	const limit = 32 << 20
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return Reply{}, err
	}
	if len(data) > limit {
		return Reply{}, errors.New("响应内容过大")
	}
	kind, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	text := string(data)
	if strings.HasPrefix(kind, "image/") && len(data) > 0 {
		text = "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(data)
	}
	return Reply{response.StatusCode, response.Request.URL.String(), text, kind}, nil
}

func dmhyHost(host string) bool { return host == "www.dmhy.org" || host == "share.dmhy.org" }

func (call *request) form(fields url.Values, field string, file Torrent) error {
	var buffer bytes.Buffer
	writer := multipart.NewWriter(&buffer)
	for key, values := range fields {
		for _, value := range values {
			if err := writer.WriteField(key, value); err != nil {
				return err
			}
		}
	}
	if field != "" {
		filename := strings.NewReplacer("\r", "_", "\n", "_", "\"", "_", "\\", "_").Replace(file.Name)
		part, err := writer.CreatePart(textproto.MIMEHeader{
			"Content-Disposition": {fmt.Sprintf(`form-data; name="%s"; filename="%s"`, field, filename)},
			"Content-Type":        {"application/x-bittorrent"},
		})
		if err != nil {
			return err
		}
		if _, err = part.Write(file.Bytes); err != nil {
			return err
		}
	}
	if err := writer.Close(); err != nil {
		return err
	}
	if call.headers == nil {
		call.headers = map[string]string{}
	}
	call.headers["Content-Type"] = writer.FormDataContentType()
	call.method, call.body = "POST", buffer.Bytes()
	return nil
}

func (call *request) postJSON(data Document) error {
	encoded, err := json.Marshal(data)
	if err != nil {
		return err
	}
	if call.headers == nil {
		call.headers = map[string]string{}
	}
	call.headers["Content-Type"] = "application/json"
	call.method, call.body = "POST", encoded
	return nil
}

var sites = map[string]string{"anibt": anibt, "mikan": "https://mikanani.me", "nyaa": "https://nyaa.si", "dmhy": "https://share.dmhy.org", "acgnxAsia": "https://share.acgnx.se", "acgnxGlobal": "https://www.acgnx.se", "bangumiMoe": "https://bangumi.moe", "acgrip": "https://acg.rip"}

type ConnectionResult struct {
	OK      bool   `json:"ok"`
	Latency int64  `json:"latencyMs"`
	Error   string `json:"error,omitempty"`
}

func (network *Network) TestSite(ctx context.Context, site string) ConnectionResult {
	start := time.Now()
	reply, err := network.send(ctx, request{method: "HEAD", address: sites[site], timeout: 15 * time.Second})
	result := ConnectionResult{Latency: time.Since(start).Milliseconds()}
	if err != nil {
		result.Error = err.Error()
	} else if reply.Status >= 500 {
		result.Error = fmt.Sprintf("HTTP %d", reply.Status)
	} else {
		result.OK = true
	}
	return result
}

func (network *Network) Query(ctx context.Context, action, value, key string, limit int) (Reply, error) {
	call := request{method: "GET", headers: map[string]string{}}
	switch action {
	case "whoami", "group", "delete", "deletion":
		call.headers["Authorization"] = "Bearer " + key
		switch action {
		case "whoami":
			call.address = anibt + "/api/releases/publish"
		case "group":
			call.address = anibt + "/api/subtitle-groups/me"
		default:
			if value == "" || value == "." || value == ".." {
				return Reply{}, errors.New("无效的发布 ID")
			}
			call.address = anibt + "/api/releases/" + url.PathEscape(value)
			if action == "delete" {
				call.method = "DELETE"
			} else {
				call.address += "/deletion"
			}
		}
	case "search":
		call.address = anibt + "/api/bgm/search?q=" + url.QueryEscape(value) + "&limit=" + strconv.Itoa(limit)
	case "details":
		id, err := strconv.Atoi(value)
		if err != nil || id <= 0 {
			return Reply{}, errors.New("无效的 bgmId")
		}
		call.address = "https://api.bgm.tv/v0/subjects/" + value
		call.headers["User-Agent"] = "AniBT-Publish/0.1"
	case "bangumi", "subtitleGroup", "publishGroup":
		call.timeout = 8 * time.Second
		call.address = "https://api.mikanani.me/api/" + action + "/search/" + url.PathEscape(value)
	case "mikanSearch", "mikanSeason", "mikanDetail":
		path := "/api/v1/bangumi"
		switch action {
		case "mikanSearch":
			keyword := strings.TrimSpace(value)
			if keyword == "" || limit < 1 {
				return Reply{}, errors.New("无效的蜜柑搜索关键词或页码")
			}
			path = "/api/v1/search?" + url.Values{"q": {keyword}, "page": {strconv.Itoa(limit)}, "pageSize": {"100"}}.Encode()
		case "mikanDetail":
			id, err := strconv.Atoi(value)
			if err != nil || id <= 0 {
				return Reply{}, errors.New("无效的蜜柑番剧 ID")
			}
			path += "/" + strconv.Itoa(id)
		}
		call.headers["Accept"] = "application/json"
		call.timeout = 5 * time.Second
		call.address = sites["mikan"] + path
		reply, err := network.send(ctx, call)
		if ctx.Err() != nil || network.offline || (err == nil && reply.Status < 500) {
			return reply, err
		}
		call.address = "https://mikanime.tv" + path
	case "convert":
		call.address = "https://api.zhconvert.org/convert"
		call.method = "POST"
		call.headers["Content-Type"] = "application/x-www-form-urlencoded"
		call.body = []byte(url.Values{"text": {value}, "converter": {"Traditional"}}.Encode())
	case "anibtGroups":
		id, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil || id <= 0 {
			return Reply{}, errors.New("无效的 bgmId")
		}
		call.address = anibt + "/api/anime/groups?bgmId=" + strconv.Itoa(id)
	case "anibtRssAnime":
		rawId, rawSlug, _ := strings.Cut(value, "|")
		id, err := strconv.Atoi(strings.TrimSpace(rawId))
		if err != nil || id <= 0 {
			return Reply{}, errors.New("无效的 bgmId")
		}
		params := url.Values{"bgmId": {strconv.Itoa(id)}, "limit": {"100"}}
		if slug := strings.TrimSpace(rawSlug); slug != "" {
			if !validSlug(slug) {
				return Reply{}, errors.New("无效的字幕组 slug")
			}
			params.Set("groupSlug", slug)
		}
		call.address = anibt + "/rss/anime.xml?" + params.Encode()
	case "anibtRssGroup":
		slug := strings.TrimSpace(value)
		if !validSlug(slug) {
			return Reply{}, errors.New("无效的字幕组 slug")
		}
		call.address = anibt + "/rss/group/" + url.PathEscape(slug) + ".xml?limit=100"
	default:
		return Reply{}, errors.New("未知的查询")
	}
	return network.send(ctx, call)
}

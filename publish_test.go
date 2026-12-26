package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
)

func TestSiteRequests(test *testing.T) {
	file := Torrent{Name: "样本.torrent", Bytes: []byte{0, 1, 254, 255}}
	account := Account{Username: "demo", Password: "sample", Key: "fixture", Token: "test", UID: "76", Team: true, SubtitleGroup: new(42), PublishGroup: new(35)}
	data := Upload{Title: "测试", Description: `<img src="https://example.invalid/test">`, Address: "https://www.dmhy.org/topics/add", Team: "0", MikanID: new(12), IDType: "bgm", ID: "5", Preview: true, Nyaa: true, Languages: []string{"CHS", "CHT"}}
	fields := map[string]string{"anibt": "torrent", "nyaa": "torrent", "dmhy": "bt_file", "bangumiMoe": "file", "acgnxAsia": "bt_file", "acgnxGlobal": "bt_file"}
	for site := range sites {
		test.Run(site, func(test *testing.T) {
			call, err := uploadRequest(site, account, data, file)
			mustSucceed(test, err)
			if call.method != "POST" {
				test.Fatal("wrong method")
			}
			if site == "mikan" {
				var body Document
				mustSucceed(test, json.Unmarshal(call.body, &body))
				if call.address != "https://api.mikanani.me/api/episode" || call.headers["Authorization"] != "MikanHash test" || body["torrentBase64"] != base64.StdEncoding.EncodeToString(file.Bytes) || body["bangumiId"] != 12.0 || body["subtitleGroupId"] != 42.0 || body["publishGroupId"] != 35.0 || len(body) != 6 {
					test.Fatal("incorrect Mikan request")
				}
				return
			}
			if site == "acgrip" {
				var body Document
				mustSucceed(test, json.Unmarshal(call.body, &body))
				if call.address != acgripPublishV1+"/posts" || call.headers["Authorization"] != "Bearer test" || body["title"] != data.Title || body["category_id"] != 1.0 || body["content"] != data.Description || body["content_format"] != "markdown" || body["torrent"] != base64.StdEncoding.EncodeToString(file.Bytes) || body["team_id"] != 35.0 {
					test.Fatalf("incorrect ACG.RIP v1 request: addr=%s auth=%s body=%+v", call.address, call.headers["Authorization"], body)
				}
				// 个人发布不发送 team_id；兼容旧版 apiUrl 和 tpx:// 前缀
				personalAcc := Account{Token: "tpx://acg.rip/7233-abc", APIURL: "https://acg.rip/api/post", Team: false, PublishGroup: new(35)}
				personalCall, err := uploadRequest("acgrip", personalAcc, Upload{Title: "P", Description: "md"}, file)
				mustSucceed(test, err)
				var personalBody Document
				mustSucceed(test, json.Unmarshal(personalCall.body, &personalBody))
				if personalCall.address != acgripPublishV1+"/posts" || personalCall.headers["Authorization"] != "Bearer 7233-abc" || personalBody["team_id"] != nil {
					test.Fatalf("incorrect ACG.RIP personal request: addr=%s auth=%s body=%+v", personalCall.address, personalCall.headers["Authorization"], personalBody)
				}
				return
			}
			req, err := http.NewRequest(call.method, call.address, bytes.NewReader(call.body))
			mustSucceed(test, err)
			req.Header.Set("Content-Type", call.headers["Content-Type"])
			mustSucceed(test, req.ParseMultipartForm(1<<20))
			part, meta, err := req.FormFile(fields[site])
			mustSucceed(test, err)
			defer part.Close()
			payload, err := io.ReadAll(part)
			mustSucceed(test, err)
			if !bytes.Equal(file.Bytes, payload) || file.Name != meta.Filename || meta.Header.Get("Content-Type") != "application/x-bittorrent" {
				test.Fatal("torrent part changed")
			}
			form := req.PostForm
			switch site {
			case "anibt":
				if !slices.Equal(form["language"], data.Languages) || form.Get("version") != "v1" || form.Get("preview") != "true" || form.Get("nyaaCategory") != "1_3" || form.Has("publishedAt") || form.Has("format") || call.headers["Authorization"] != "Bearer fixture" {
					test.Fatal("incorrect AniBT fields")
				}
			case "nyaa":
				var body Document
				mustSucceed(test, json.Unmarshal([]byte(form.Get("torrent_data")), &body))
				if body["trusted"] != true || body["category"] != "1_3" || call.headers["Authorization"] != "Basic ZGVtbzpzYW1wbGU=" {
					test.Fatal("incorrect Nyaa metadata")
				}
			case "dmhy":
				if call.address != data.Address || call.headers["Referer"] != data.Address || form.Get("team_id") != "0" || form.Get("poster_url") != "https://example.invalid/test" {
					test.Fatal("lost DMHY host, identity or poster")
				}
			case "bangumiMoe":
				if form.Get("team_id") != data.Team || form.Get("category_tag_id") != "549ef207fe682f7549f1ea90" {
					test.Fatal("incorrect team fields")
				}
			case "acgnxAsia", "acgnxGlobal":
				if form.Get("uid") != account.UID || form.Get("api_token") != account.Token || form.Get("sort_id") != map[string]string{"acgnxAsia": "1", "acgnxGlobal": "4"}[site] {
					test.Fatal("incorrect AcgnX fields")
				}
			}
		})
	}
}

type testTransport func(*http.Request) (*http.Response, error)

func (send testTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return send(req)
}

func TestMikanPublicQueries(test *testing.T) {
	var requests []string
	network := Network{transport: testTransport(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodGet || req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" {
			test.Fatal("unexpected method or credentials on public lookup")
		}
		requests = append(requests, req.URL.String())
		status := http.StatusOK
		if req.URL.Path == "/api/v1/bangumi/999" {
			status = http.StatusNotFound
		} else if req.URL.Host == "mikanani.me" && req.URL.Path == "/api/v1/search" {
			status = http.StatusBadGateway
		}
		return &http.Response{Request: req, StatusCode: status, Body: http.NoBody}, nil
	})}
	keyword := "药屋 + &/第三季#"
	for _, input := range []struct {
		action, value string
		page          int
	}{
		{"mikanSeason", "", 1}, {"mikanDetail", "4106", 0}, {"mikanDetail", "999", 0},
		{"mikanSearch", keyword, 2}, {"publishGroup", "Nix-Raws", 0},
	} {
		_, err := network.Query(test.Context(), input.action, input.value, "unused", input.page)
		mustSucceed(test, err)
	}
	for _, bad := range []string{"0", "-1", "../search", "1?q=2"} {
		if _, err := network.Query(test.Context(), "mikanDetail", bad, "", 0); err == nil {
			test.Fatal("accepted invalid Mikan ID")
		}
	}
	for _, bad := range []struct {
		query string
		page  int
	}{{"  ", 1}, {keyword, 0}} {
		if _, err := network.Query(test.Context(), "mikanSearch", bad.query, "", bad.page); err == nil {
			test.Fatal("accepted invalid Mikan query")
		}
	}
	search := "/api/v1/search?page=2&pageSize=100&q=" + url.QueryEscape(keyword)
	if !slices.Equal(requests, []string{
		"https://mikanani.me/api/v1/bangumi", "https://mikanani.me/api/v1/bangumi/4106", "https://mikanani.me/api/v1/bangumi/999",
		"https://mikanani.me" + search, "https://mikanime.tv" + search, "https://api.mikanani.me/api/publishGroup/search/Nix-Raws",
	}) {
		test.Fatal(strings.Join(requests, "\n"))
	}
}

func TestRedirectsAndProxy(test *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/login" {
			writer.WriteHeader(http.StatusOK)
			return
		}
		http.Redirect(writer, req, "/login", http.StatusFound)
	}))
	defer server.Close()
	network := &Network{}
	network.Apply(Proxy{Mode: "direct"})
	reply, err := network.send(test.Context(), request{address: server.URL, method: "GET", noRedirect: true})
	mustSucceed(test, err)
	if reply.Status != http.StatusFound {
		test.Fatal("mistook redirected login for a valid session")
	}
	for _, scheme := range []string{"http", "https", "socks5"} {
		network.Apply(Proxy{Mode: "custom", Type: scheme, Host: "::1", Port: 7890, Username: "a@b", Password: "a:b"})
		proxy, err := network.transport.(*http.Transport).Proxy(&http.Request{URL: &url.URL{Scheme: "https", Host: "example.invalid"}})
		mustSucceed(test, err)
		if proxy.Scheme != scheme || proxy.Host != "[::1]:7890" || proxy.User.Username() != "a@b" {
			test.Fatal("incorrect custom proxy")
		}
	}
}

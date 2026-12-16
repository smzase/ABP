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
	"testing"
)

func TestSiteRequests(test *testing.T) {
	file := Torrent{Name: "样本.torrent", Bytes: []byte{0, 1, 254, 255}}
	account := Account{Username: "demo", Password: "sample", Key: "fixture", Token: "test", UID: "76", Team: true, SubtitleGroup: new(42), PublishGroup: new(35)}
	data := Upload{Title: "测试", Description: `<img src="https://example.invalid/test">`, Address: "https://www.dmhy.org/topics/add", Team: "0", MikanID: new(12), IDType: "bgm", ID: "5", Preview: true, Nyaa: true, Languages: []string{"CHS", "CHT"}}
	fields := map[string]string{"anibt": "torrent", "nyaa": "torrent", "dmhy": "bt_file", "bangumiMoe": "file", "acgnxAsia": "bt_file", "acgnxGlobal": "bt_file", "acgrip": "post[torrent]"}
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
				if call.headers["Authorization"] != "MikanHash test" || body["torrentBase64"] != base64.StdEncoding.EncodeToString(file.Bytes) || body["bangumiId"] != 12.0 || body["subtitleGroupId"] != 42.0 || body["publishGroupId"] != 35.0 || len(body) != 6 {
					test.Fatal("incorrect Mikan request")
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
			case "acgrip":
				if call.headers["X-API-TOKEN"] != account.Token || form.Get("post[post_as_team]") != "1" {
					test.Fatal("incorrect ACG.RIP fields")
				}
			}
		})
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

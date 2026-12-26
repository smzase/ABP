package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestManageFetchRequests(test *testing.T) {
	account := Account{UserAgent: "TestAgent/1.0", Token: "tpx://acg.rip/7233-abc", APIURL: "https://acg.rip/api/post"}
	cases := []struct {
		site, path, wantURL string
		wantNoRedirect      bool
		wantAuth            string
	}{
		{"mikan", "/Home/ManagePublish", "https://mikanani.me/Home/ManagePublish", true, ""},
		{"mikan", "/Home/AntiforgeryToken", "https://mikanani.me/Home/AntiforgeryToken", true, ""},
		{"nyaa", "/user/Clarita?q=test+anime&p=2", "https://nyaa.si/user/Clarita?p=2&q=test+anime", false, ""},
		{"nyaa", "/view/2198893/edit", "https://nyaa.si/view/2198893/edit", true, ""},
		{"dmhy", "https://www.dmhy.org/topics/mlist/scope/team/page/2?keyword=Nia", "https://www.dmhy.org/topics/mlist/scope/team/page/2?keyword=Nia", false, ""},
		{"dmhy", "https://share.dmhy.org/topics/del/id/733016", "https://share.dmhy.org/topics/del/id/733016", true, ""},
		{"bangumiMoe", "/api/torrent/team?team_id=abc123&p=3", "https://bangumi.moe/api/torrent/team?p=3&team_id=abc123", false, ""},
		{"acgnxAsia", "/user.php?o=data&type=team&keyword=Nia", "https://share.acgnx.se/user.php?o=data&type=team&keyword=Nia", false, ""},
		{"acgnxGlobal", "/user.php?o=myaccount", "https://www.acgnx.se/user.php?o=myaccount", false, ""},
		{"acgrip", "/me", "https://acg.rip/api/ncp/publish/v1/me", true, "Bearer 7233-abc"},
		{"acgrip", "/posts/370329", "https://acg.rip/api/ncp/publish/v1/posts/370329", true, "Bearer 7233-abc"},
		{"acgrip", "/api/public/posts?team_id=203&order=time&page=2&term=Nia", "https://acg.rip/api/public/posts?order=time&page=2&team_id=203&term=Nia", false, ""},
	}
	for _, tc := range cases {
		call, err := manageFetchRequest(tc.site, account, tc.path)
		mustSucceed(test, err)
		if call.method != http.MethodGet || call.address != tc.wantURL || call.noRedirect != tc.wantNoRedirect || call.headers["Authorization"] != tc.wantAuth {
			test.Fatalf("%s %s => got (%s, %s, noRedirect=%v, auth=%q), want (%s, noRedirect=%v, auth=%q)", tc.site, tc.path, call.method, call.address, call.noRedirect, call.headers["Authorization"], tc.wantURL, tc.wantNoRedirect, tc.wantAuth)
		}
	}

	rejected := []struct{ site, path string }{
		{"mikan", "/Home/DeletePublishedEpisode/ae6d10896a505995de4329ea6ba95e758142a549"},
		{"nyaa", "https://evil.invalid/user/foo"},
		{"nyaa", "/view/abc/edit"},
		{"dmhy", "https://evil.invalid/topics/mlist"},
		{"dmhy", "https://www.dmhy.org/topics/add"},
		{"bangumiMoe", "/api/torrent/remove"},
		{"acgnxAsia", "/user.php?o=login"},
		{"acgrip", "/"},
		{"acgrip", "/posts/abc"},
		{"acgrip", "https://evil.invalid/me"},
	}
	for _, tc := range rejected {
		if _, err := manageFetchRequest(tc.site, account, tc.path); err == nil {
			test.Fatalf("accepted forbidden manage fetch: %s %s", tc.site, tc.path)
		}
	}
	if _, err := manageFetchRequest("acgrip", Account{Token: "7233-abc", APIURL: "https://evil.invalid/api/ncp/publish/v1"}, "/me"); err == nil {
		test.Fatal("accepted non-acg.rip apiUrl")
	}

	// Bangumi.moe v2 keyword search (POST JSON)
	searchCall, err := manageFetchRequest("bangumiMoe", account, "/api/v2/torrent/search?query=%E6%89%8D%E5%A5%B3&p=2")
	mustSucceed(test, err)
	var searchBody Document
	mustSucceed(test, json.Unmarshal(searchCall.body, &searchBody))
	if searchCall.method != http.MethodPost || searchCall.address != "https://bangumi.moe/api/v2/torrent/search" || searchBody["query"] != "才女" || searchBody["p"] != 2.0 {
		test.Fatalf("unexpected bangumiMoe search call: %+v body=%+v", searchCall, searchBody)
	}
	if _, err := manageFetchRequest("bangumiMoe", account, "/api/v2/torrent/search?query="); err == nil {
		test.Fatal("accepted empty bangumiMoe search query")
	}
}

func TestManageDeleteRequests(test *testing.T) {
	account := Account{UserAgent: "TestAgent/1.0"}
	hash := "ae6d10896a505995de4329ea6ba95e758142a549"

	// Mikan
	call, err := manageDeleteRequest("mikan", account, ManageDeleteTarget{InfoHash: strings.ToUpper(hash), Token: "af-token"})
	mustSucceed(test, err)
	if call.method != http.MethodPost || call.address != "https://mikanani.me/Home/DeletePublishedEpisode/"+hash || call.headers["RequestVerificationToken"] != "af-token" {
		test.Fatalf("unexpected mikan delete request: %+v", call)
	}
	if _, err := manageDeleteRequest("mikan", account, ManageDeleteTarget{InfoHash: "bad", Token: "t"}); err == nil {
		test.Fatal("accepted invalid mikan hash")
	}

	// Nyaa
	call, err = manageDeleteRequest("nyaa", account, ManageDeleteTarget{RemoteID: "2198893"})
	mustSucceed(test, err)
	if call.method != http.MethodPost || call.address != "https://nyaa.si/view/2198893/edit" || string(call.body) != "delete=Delete" || !call.noRedirect {
		test.Fatalf("unexpected nyaa delete request: %+v body=%q", call, string(call.body))
	}
	if _, err := manageDeleteRequest("nyaa", account, ManageDeleteTarget{RemoteID: "abc"}); err == nil {
		test.Fatal("accepted non-numeric nyaa id")
	}

	// DMHY
	call, err = manageDeleteRequest("dmhy", account, ManageDeleteTarget{
		RemoteID: "733016",
		Origin:   "https://share.dmhy.org",
		Fields:   map[string]string{"op": "del", "bt_data_id": "733016"},
	})
	mustSucceed(test, err)
	values, err := url.ParseQuery(string(call.body))
	mustSucceed(test, err)
	if call.method != http.MethodPost || call.address != "https://share.dmhy.org/topics/del/id/733016" || values.Get("op") != "del" || values.Get("bt_data_id") != "733016" {
		test.Fatalf("unexpected dmhy delete request: %+v body=%q", call, string(call.body))
	}
	if _, err := manageDeleteRequest("dmhy", account, ManageDeleteTarget{RemoteID: "733016", Origin: "https://evil.invalid", Fields: map[string]string{"op": "del"}}); err == nil {
		test.Fatal("accepted invalid dmhy origin")
	}

	// Bangumi.moe
	call, err = manageDeleteRequest("bangumiMoe", account, ManageDeleteTarget{RemoteID: "6b260723992853e4c9794688"})
	mustSucceed(test, err)
	var body Document
	mustSucceed(test, json.Unmarshal(call.body, &body))
	if call.method != http.MethodPost || call.address != "https://bangumi.moe/api/torrent/remove" || body["_id"] != "6b260723992853e4c9794688" {
		test.Fatalf("unexpected bangumiMoe delete request: %+v", call)
	}

	// ACG.RIP Publish API v1
	acgripAcc := Account{UserAgent: "TestAgent/1.0", Token: "tpx://acg.rip/7233-abc", APIURL: "https://acg.rip/api/ncp/sandbox/v1"}
	call, err = manageDeleteRequest("acgrip", acgripAcc, ManageDeleteTarget{RemoteID: "370329"})
	mustSucceed(test, err)
	if call.method != http.MethodDelete || call.address != "https://acg.rip/api/ncp/sandbox/v1/posts/370329" || call.headers["Authorization"] != "Bearer 7233-abc" || !call.noRedirect {
		test.Fatalf("unexpected acgrip delete request: %+v", call)
	}
	if _, err := manageDeleteRequest("acgrip", acgripAcc, ManageDeleteTarget{RemoteID: "abc"}); err == nil {
		test.Fatal("accepted non-numeric acgrip post id")
	}
	if _, err := manageDeleteRequest("acgrip", Account{UserAgent: "TestAgent/1.0"}, ManageDeleteTarget{RemoteID: "370329"}); err == nil {
		test.Fatal("accepted acgrip delete without token")
	}
}

func TestAnibtFeedQueries(test *testing.T) {
	var seen []string
	network := Network{transport: testTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		return &http.Response{Request: req, StatusCode: http.StatusOK, Body: http.NoBody}, nil
	})}
	for _, input := range []struct{ action, value string }{
		{"anibtGroups", "568244"},
		{"anibtRssAnime", "568244|kirara-fantasia"},
		{"anibtRssGroup", "kirara-fantasia"},
	} {
		_, err := network.Query(test.Context(), input.action, input.value, "", 0)
		mustSucceed(test, err)
	}
	for _, bad := range []struct{ action, value string }{
		{"anibtGroups", "0"},
		{"anibtRssAnime", "568244|../bad"},
		{"anibtRssGroup", "bad/slug"},
	} {
		if _, err := network.Query(test.Context(), bad.action, bad.value, "", 0); err == nil {
			test.Fatalf("accepted invalid AniBT feed query: %+v", bad)
		}
	}
	want := []string{
		"https://anibt.net/api/anime/groups?bgmId=568244",
		"https://anibt.net/rss/anime.xml?bgmId=568244&groupSlug=kirara-fantasia&limit=100",
		"https://anibt.net/rss/group/kirara-fantasia.xml?limit=100",
	}
	if strings.Join(seen, "\n") != strings.Join(want, "\n") {
		test.Fatalf("got:\n%s\nwant:\n%s", strings.Join(seen, "\n"), strings.Join(want, "\n"))
	}
}

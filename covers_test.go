package main

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// 最小合法 1x1 PNG 图片
var tinyPNG, _ = base64.StdEncoding.DecodeString(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
)

func TestCoversDownloadAndCache(test *testing.T) {
	dir := test.TempDir()
	store := &Storage{}
	mustSucceed(test, store.init(dir))
	network := &Network{}
	network.Apply(Proxy{Mode: "direct"})
	covers := newCovers(store, network)

	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/cover.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(tinyPNG)
		case "/text":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("not an image"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	url := server.URL + "/cover.png"
	first, err := covers.Resolve(context.Background(), url)
	mustSucceed(test, err)
	if !strings.HasPrefix(first, "data:image/png;base64,") {
		test.Fatalf("unexpected data url: %q", first)
	}
	if hits.Load() != 1 {
		test.Fatalf("expected 1 network fetch, got %d", hits.Load())
	}

	// 验证磁盘已落地到 covers/ 目录
	entries, err := os.ReadDir(filepath.Join(dir, "covers"))
	mustSucceed(test, err)
	if len(entries) != 1 || !strings.HasSuffix(entries[0].Name(), ".png") {
		test.Fatalf("expected cached png in covers/, got %v", entries)
	}

	// 关闭服务端后再次读取，应直接命中本地缓存
	server.Close()
	second, err := covers.Resolve(context.Background(), url)
	mustSucceed(test, err)
	if second != first {
		test.Fatal("cached cover did not match original")
	}

	// 非图片响应应被拒绝
	server2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("plain text"))
	}))
	defer server2.Close()
	if _, err := covers.Resolve(context.Background(), server2.URL+"/text"); err == nil {
		test.Fatal("accepted non-image cover response")
	}
}

func TestCoversImportLocalAndValidation(test *testing.T) {
	dir := test.TempDir()
	store := &Storage{}
	mustSucceed(test, store.init(dir))
	covers := newCovers(store, &Network{offline: true})

	src := filepath.Join(test.TempDir(), "poster.png")
	mustSucceed(test, os.WriteFile(src, tinyPNG, 0600))

	ref, err := covers.importLocalFile(src)
	mustSucceed(test, err)
	if !strings.HasPrefix(ref, "cover://local-") || !strings.HasSuffix(ref, ".png") {
		test.Fatalf("unexpected local cover ref: %q", ref)
	}
	resolved, err := covers.Resolve(context.Background(), ref)
	mustSucceed(test, err)
	if !strings.HasPrefix(resolved, "data:image/png;base64,") {
		test.Fatalf("unexpected resolved local cover: %q", resolved)
	}

	// 拒绝路径穿越
	for _, bad := range []string{"cover://../config.json", "cover://a/b.png", "cover://.."} {
		if _, err := covers.Resolve(context.Background(), bad); err == nil {
			test.Fatalf("accepted invalid cover ref: %q", bad)
		}
	}

	// 空字符串返回空
	empty, err := covers.Resolve(context.Background(), "   ")
	mustSucceed(test, err)
	if empty != "" {
		test.Fatalf("expected empty result for blank source, got %q", empty)
	}
}

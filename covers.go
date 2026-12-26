package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const (
	coversDirName  = "covers"
	localCoverPref = "cover://"
	coverSizeLimit = 10 << 20
)

var (
	coverExtensions = []string{".jpg", ".png", ".webp", ".gif", ".avif", ".jpeg"}
	safeCoverName   = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)
)

type coverFlight struct {
	done chan struct{}
	data string
	err  error
}

type Covers struct {
	storage  *Storage
	network  *Network
	mu       sync.Mutex
	inflight map[string]*coverFlight
}

func newCovers(storage *Storage, network *Network) *Covers {
	return &Covers{
		storage:  storage,
		network:  network,
		inflight: map[string]*coverFlight{},
	}
}

func coverHash(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])[:24]
}

func detectImageMIME(data []byte, headerType string) string {
	kind, _, _ := mime.ParseMediaType(headerType)
	kind = strings.ToLower(strings.TrimSpace(kind))
	if strings.HasPrefix(kind, "image/") && kind != "image/svg+xml" {
		return kind
	}
	detected := strings.ToLower(http.DetectContentType(data))
	if strings.HasPrefix(detected, "image/") && detected != "image/svg+xml" {
		return detected
	}
	// AVIF / WebP fallback magic check
	if len(data) >= 12 {
		if string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP" {
			return "image/webp"
		}
		if string(data[4:8]) == "ftyp" && (strings.Contains(string(data[8:12]), "avif") || strings.Contains(string(data[8:12]), "avis")) {
			return "image/avif"
		}
	}
	return ""
}

func extensionForImageMIME(kind string) string {
	switch kind {
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/avif":
		return ".avif"
	default:
		return ".jpg"
	}
}

func mimeForExtension(ext string) string {
	switch strings.ToLower(ext) {
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".avif":
		return "image/avif"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	default:
		return ""
	}
}

func encodeCoverDataURL(data []byte, fallbackExt string) (string, error) {
	if len(data) == 0 {
		return "", errors.New("封面图片为空")
	}
	kind := detectImageMIME(data, mimeForExtension(fallbackExt))
	if kind == "" {
		return "", errors.New("不支持的图片格式")
	}
	return "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

func (c *Covers) coversDir() string {
	return filepath.Join(c.storage.Dir(), coversDirName)
}

func (c *Covers) readLocalFile(name string) (string, error) {
	clean := filepath.Base(name)
	if clean != name || clean == "." || clean == ".." || !safeCoverName.MatchString(clean) {
		return "", errors.New("无效的封面文件名")
	}
	c.storage.mu.Lock()
	file := filepath.Join(c.storage.dir, coversDirName, clean)
	data, err := os.ReadFile(file)
	c.storage.mu.Unlock()
	if err != nil {
		return "", err
	}
	return encodeCoverDataURL(data, filepath.Ext(clean))
}

func (c *Covers) readCachedURL(rawURL string) (string, bool) {
	prefix := coverHash(rawURL)
	c.storage.mu.Lock()
	dir := filepath.Join(c.storage.dir, coversDirName)
	var data []byte
	var foundExt string
	for _, ext := range coverExtensions {
		if raw, err := os.ReadFile(filepath.Join(dir, prefix+ext)); err == nil && len(raw) > 0 {
			data = raw
			foundExt = ext
			break
		}
	}
	c.storage.mu.Unlock()
	if len(data) == 0 {
		return "", false
	}
	encoded, err := encodeCoverDataURL(data, foundExt)
	if err != nil {
		return "", false
	}
	return encoded, true
}

func (c *Covers) writeCoverBytes(fileName string, data []byte) error {
	c.storage.mu.Lock()
	defer c.storage.mu.Unlock()
	return atomicWrite(filepath.Join(c.storage.dir, coversDirName, fileName), data)
}

func (c *Covers) downloadImage(ctx context.Context, rawURL string) ([]byte, string, error) {
	if c.network == nil || c.network.offline {
		return nil, "", errors.New("offline test")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return nil, "", errors.New("无效的封面地址")
	}
	c.network.mu.Lock()
	transport := c.network.transport
	c.network.mu.Unlock()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, "", errors.New("无效的封面地址")
	}
	req.Header.Set("User-Agent", defaultUA)
	req.Header.Set("Accept", "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8")
	client := http.Client{
		Transport: transport,
		Timeout:   25 * time.Second,
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("重定向次数过多")
			}
			if next.URL.Scheme != "https" && next.URL.Scheme != "http" {
				return errors.New("无效的重定向协议")
			}
			next.Header.Del("Cookie")
			next.Header.Del("Authorization")
			return nil
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", errors.New("下载封面失败")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, coverSizeLimit+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) == 0 {
		return nil, "", errors.New("封面图片为空")
	}
	if len(data) > coverSizeLimit {
		return nil, "", errors.New("封面图片超过 10MB 上限")
	}
	kind := detectImageMIME(data, resp.Header.Get("Content-Type"))
	if kind == "" {
		return nil, "", errors.New("响应内容不是有效的图片")
	}
	return data, kind, nil
}

// Resolve 读取本地缓存封面，若未缓存则下载到数据目录 covers/ 并返回 data URL。
func (c *Covers) Resolve(ctx context.Context, source string) (string, error) {
	source = strings.TrimSpace(source)
	if source == "" {
		return "", nil
	}
	if strings.HasPrefix(source, localCoverPref) {
		return c.readLocalFile(strings.TrimPrefix(source, localCoverPref))
	}
	if strings.HasPrefix(source, "data:image/") {
		return source, nil
	}
	if cached, ok := c.readCachedURL(source); ok {
		return cached, nil
	}

	c.mu.Lock()
	if flight, ok := c.inflight[source]; ok {
		c.mu.Unlock()
		select {
		case <-flight.done:
			return flight.data, flight.err
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	flight := &coverFlight{done: make(chan struct{})}
	c.inflight[source] = flight
	c.mu.Unlock()

	defer func() {
		close(flight.done)
		c.mu.Lock()
		delete(c.inflight, source)
		c.mu.Unlock()
	}()

	data, kind, err := c.downloadImage(ctx, source)
	if err != nil {
		flight.err = err
		return "", err
	}
	fileName := coverHash(source) + extensionForImageMIME(kind)
	if err := c.writeCoverBytes(fileName, data); err != nil {
		flight.err = err
		return "", err
	}
	encoded := "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(data)
	flight.data = encoded
	return encoded, nil
}

// Pick 打开本地图片选择器并将所选图片复制到 covers/ 目录，返回 cover:// 引用。
func (c *Covers) Pick(ctx context.Context) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx),
		Title:  "选择封面图片",
		Filters: []mygo.FileFilter{
			{Name: "Images", Extensions: []string{"png", "jpg", "jpeg", "webp", "gif", "avif"}},
		},
	})
	if err != nil || len(paths) == 0 {
		return "", err
	}
	return c.importLocalFile(paths[0])
}

func (c *Covers) importLocalFile(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.Size() > coverSizeLimit {
		return "", errors.New("封面图片超过 10MB 上限")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	kind := detectImageMIME(data, mimeForExtension(filepath.Ext(path)))
	if kind == "" {
		return "", errors.New("不支持的图片格式")
	}
	sum := sha256.Sum256(data)
	fileName := "local-" + hex.EncodeToString(sum[:])[:24] + extensionForImageMIME(kind)
	if err := c.writeCoverBytes(fileName, data); err != nil {
		return "", err
	}
	return localCoverPref + fileName, nil
}

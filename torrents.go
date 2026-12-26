package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

type Torrent struct {
	Name  string `json:"name"`
	Bytes []byte `json:"bytes"`
}

type Torrents struct {
	storage *Storage
	live    sync.Map
}

func readFiles(paths []string) []Torrent {
	files := make([]Torrent, 0, len(paths))
	for _, path := range paths {
		if !strings.EqualFold(filepath.Ext(path), ".torrent") {
			continue
		}
		if data, err := os.ReadFile(path); err == nil {
			files = append(files, Torrent{filepath.Base(path), data})
		}
	}
	return files
}

func (pool *Torrents) Pick(ctx context.Context) ([]Torrent, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "选择种子文件", Multiple: true, Filters: []mygo.FileFilter{{Name: "Torrent", Extensions: []string{"torrent"}}}})
	return readFiles(paths), err
}

func (pool *Torrents) Add(file Torrent) string {
	var id [16]byte
	rand.Read(id[:])
	token := hex.EncodeToString(id[:])
	pool.live.Store(token, file)
	return token
}

func (pool *Torrents) Remove(token string) { pool.live.Delete(token) }

var unsafeID = regexp.MustCompile(`[^a-zA-Z0-9_-]`)

func archivePath(id string) string {
	return filepath.Join("pending-torrents", unsafeID.ReplaceAllString(id, "_")+".torrent")
}

func (pool *Torrents) Archive(token, id string) error {
	file, ok := pool.live.Load(token)
	if !ok {
		return errors.New("种子已不在内存中，请重新添加文件")
	}
	pool.storage.mu.Lock()
	defer pool.storage.mu.Unlock()
	return atomicWrite(filepath.Join(pool.storage.dir, archivePath(id)), file.(Torrent).Bytes)
}

func (pool *Torrents) Restore(id string) ([]byte, error) {
	pool.storage.mu.Lock()
	defer pool.storage.mu.Unlock()
	return os.ReadFile(filepath.Join(pool.storage.dir, archivePath(id)))
}

func (pool *Torrents) RemoveArchive(id string) error {
	pool.storage.mu.Lock()
	defer pool.storage.mu.Unlock()
	err := os.Remove(filepath.Join(pool.storage.dir, archivePath(id)))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

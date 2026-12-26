package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"golang.org/x/crypto/scrypt"
)

type Document = map[string]any

func object(value any) Document {
	doc, _ := value.(Document)
	return doc
}

type envelope struct {
	Version   int    `json:"version"`
	Algorithm string `json:"alg"`
	IV        []byte `json:"iv"`
	Tag       []byte `json:"tag"`
	Data      []byte `json:"data"`
}

var portableCipher = sync.OnceValues(func() (cipher.AEAD, error) {
	key, err := scrypt.Key([]byte("anibt-publish/secrets/v1"), []byte("AniBT Publish::secrets::2026"), 16384, 8, 1, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
})

func sealSecrets(values map[string]string) ([]byte, error) {
	box, err := portableCipher()
	if err != nil {
		return nil, err
	}
	plain, err := json.Marshal(values)
	if err != nil {
		return nil, err
	}
	iv := make([]byte, box.NonceSize())
	if _, err = rand.Read(iv); err != nil {
		return nil, err
	}
	sealed := box.Seal(nil, iv, plain, nil)
	split := len(sealed) - box.Overhead()
	return json.Marshal(envelope{1, "aes-256-gcm", iv, sealed[split:], sealed[:split]})
}

func openSecrets(raw []byte) (map[string]string, error) {
	box, err := portableCipher()
	if err != nil {
		return nil, err
	}
	var env envelope
	if json.Unmarshal(raw, &env) != nil || env.Algorithm != "aes-256-gcm" || len(env.IV) != box.NonceSize() || len(env.Tag) != box.Overhead() {
		return nil, errors.New("invalid secrets envelope")
	}
	plain, err := box.Open(nil, env.IV, append(env.Data, env.Tag...), nil)
	if err != nil {
		return nil, err
	}
	var decoded Document
	if err = json.Unmarshal(plain, &decoded); err != nil || decoded == nil {
		return nil, errors.New("invalid secrets document")
	}
	values := map[string]string{}
	for key, value := range decoded {
		if text, ok := value.(string); ok && text != "" {
			values[key] = text
		}
	}
	return values, nil
}

func transferSecrets(doc Document, secrets map[string]string, saving bool) {
	transfer := func(account Document, prefix string, web bool) {
		if account == nil {
			return
		}
		for _, field := range []string{"username", "password", "cookies", "userAgent", "apiKey", "apiToken"} {
			if web && strings.HasPrefix(field, "api") {
				continue
			}
			key := prefix + field
			if saving {
				if field == "cookies" {
					cookies, _ := account[field].([]any)
					if cookies == nil {
						cookies = []any{}
					}
					if web || len(cookies) > 0 {
						encoded, _ := json.Marshal(cookies)
						secrets[key] = string(encoded)
					}
					account[field] = []any{}
				} else {
					value, _ := account[field].(string)
					if web || value != "" {
						secrets[key] = value
					}
					account[field] = ""
				}
			} else if value := secrets[key]; value != "" {
				if field == "cookies" {
					var cookies []any
					if json.Unmarshal([]byte(value), &cookies) == nil {
						account[field] = cookies
					}
				} else {
					account[field] = value
				}
			}
		}
	}
	_, hasWeb := doc["anibtWebAccount"]
	web := object(doc["anibtWebAccount"])
	if web == nil {
		web = Document{}
		doc["anibtWebAccount"] = web
	}
	transfer(web, "anibtWeb/", true)
	groups, _ := doc["groups"].([]any)
	for _, item := range groups {
		group := object(item)
		id, _ := group["id"].(string)
		if group == nil || id == "" {
			continue
		}
		accounts := object(group["sites"])
		if accounts == nil {
			account := Document{"enabled": true}
			for _, field := range []string{"apiKey", "slug", "scopes", "status", "lastCheckedAt"} {
				account[field] = group[field]
				delete(group, field)
			}
			accounts = Document{"anibt": account}
			group["sites"] = accounts
		}
		delete(group, "apiKey")
		if !saving {
			for site := range sites {
				if object(accounts[site]) == nil {
					accounts[site] = Document{}
				}
			}
		}
		for site, entry := range accounts {
			account := object(entry)
			if account == nil {
				continue
			}
			if site == "anibt" && !saving && secrets[id] != "" {
				account["apiKey"] = secrets[id]
			}
			transfer(account, id+"/"+site+"/", false)
			if !saving && !hasWeb && site == "anibt" {
				cookies, _ := account["cookies"].([]any)
				username, _ := account["username"].(string)
				if username != "" || len(cookies) > 0 {
					for _, key := range []string{"username", "password", "cookies", "userAgent"} {
						web[key] = account[key]
					}
					hasWeb = true
				}
			}
		}
	}
}

type Storage struct {
	mu                sync.Mutex
	root, dir, picked string
	unmatched         map[string]string
}

func defaultDirectory() (string, error) {
	if test := os.Getenv("ABP_DATA_DIR"); filepath.IsAbs(test) {
		return test, nil
	}
	return platformDirectory()
}

func selectDataRoot(preferred, legacy string) (string, error) {
	if preferred == legacy {
		return preferred, nil
	}
	for _, root := range []string{preferred, legacy} {
		for _, name := range []string{"data-location.json", "config.json", "secrets.json", "records.json", "bt-manage.json", "pending-torrents", "covers"} {
			if _, err := os.Lstat(filepath.Join(root, name)); err == nil {
				return root, nil
			} else if !errors.Is(err, fs.ErrNotExist) {
				return "", err
			}
		}
	}
	return preferred, nil
}

type locator struct {
	Directory string `json:"directory"`
}

func (store *Storage) init(root string) error {
	store.root, store.dir = root, root
	data, err := os.ReadFile(filepath.Join(root, "data-location.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var saved locator
	if json.Unmarshal(data, &saved) != nil || !filepath.IsAbs(saved.Directory) {
		return errors.New("无效的数据目录配置")
	}
	info, err := os.Stat(saved.Directory)
	if err != nil || !info.IsDir() {
		return errors.New("数据目录不可用，请检查 data-location.json")
	}
	store.dir = saved.Directory
	return nil
}

func atomicWrite(file string, data []byte) error {
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".abp-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	_, err = temp.Write(data)
	if err == nil {
		err = temp.Sync()
	}
	closeErr := temp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(temp.Name(), file)
}

func (store *Storage) read(name string) ([]byte, error) {
	file := filepath.Join(store.dir, name)
	data, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return data, err
}

func inspectGroups(doc Document, secrets map[string]string) (map[string]string, bool) {
	groups, valid := doc["groups"].([]any)
	ids := make(map[string]bool, len(groups))
	for _, item := range groups {
		group := object(item)
		id, _ := group["id"].(string)
		if id == "" || ids[id] {
			valid = false
			delete(group, "id")
			continue
		}
		ids[id] = true
	}
	unmatched := map[string]string{}
	for key, value := range secrets {
		if ids[key] || strings.HasPrefix(key, "anibtWeb/") {
			continue
		}
		id, _, _ := strings.Cut(key, "/")
		if !ids[id] {
			unmatched[key] = value
		}
	}
	return unmatched, valid
}

func (store *Storage) loadArrayFile(name string) ([]any, error) {
	raw, err := store.read(name)
	if err != nil {
		return nil, err
	}
	if raw == nil {
		return []any{}, nil
	}
	var list []any
	if json.Unmarshal(raw, &list) != nil || list == nil {
		suffix := fmt.Sprintf(".broken-%d.json", time.Now().UnixNano())
		if err := atomicWrite(filepath.Join(store.dir, name+suffix), raw); err != nil {
			return nil, err
		}
		return []any{}, nil
	}
	return list, nil
}

func normalizeArray(value any) []any {
	if list, ok := value.([]any); ok && list != nil {
		return list
	}
	return []any{}
}

func (store *Storage) Load() (Document, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	raw, err := store.read("config.json")
	if err != nil {
		return nil, err
	}
	var doc Document
	if raw == nil || json.Unmarshal(raw, &doc) != nil || doc == nil {
		doc = Document{}
	}
	encrypted, err := store.read("secrets.json")
	if err != nil {
		return nil, err
	}
	var values map[string]string
	if encrypted != nil {
		values, err = openSecrets(encrypted)
	}
	unmatched, valid := inspectGroups(doc, values)
	if err != nil || !valid {
		suffix := fmt.Sprintf(".broken-%d.json", time.Now().UnixNano())
		for name, original := range map[string][]byte{"config.json": raw, "secrets.json": encrypted} {
			if original == nil {
				continue
			}
			if err := atomicWrite(filepath.Join(store.dir, name+suffix), original); err != nil {
				return nil, err
			}
		}
	}
	records, err := store.loadArrayFile("records.json")
	if err != nil {
		return nil, err
	}
	btManaged, err := store.loadArrayFile("bt-manage.json")
	if err != nil {
		return nil, err
	}
	doc["records"] = records
	doc["btManagedAnimes"] = btManaged
	store.unmatched = unmatched
	transferSecrets(doc, values, false)
	return doc, nil
}

func (store *Storage) Save(doc Document, target string) (string, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	if target != "" && target != store.picked {
		return "", errors.New("请先选择数据目录")
	}
	unmatched, valid := inspectGroups(doc, store.unmatched)
	if !valid {
		return "", errors.New("无效的发布组配置")
	}
	records := normalizeArray(doc["records"])
	btManaged := normalizeArray(doc["btManagedAnimes"])
	configDoc := make(Document, len(doc))
	for key, value := range doc {
		if key == "records" || key == "btManagedAnimes" {
			continue
		}
		configDoc[key] = value
	}
	secrets := map[string]string{}
	for key, value := range unmatched {
		secrets[key] = value
	}
	transferSecrets(configDoc, secrets, true)
	encrypted, err := sealSecrets(secrets)
	if err != nil {
		return "", err
	}
	config, err := json.MarshalIndent(configDoc, "", "  ")
	if err != nil {
		return "", err
	}
	recordsBytes, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return "", err
	}
	btBytes, err := json.MarshalIndent(btManaged, "", "  ")
	if err != nil {
		return "", err
	}
	if err = os.MkdirAll(filepath.Join(store.dir, "covers"), 0700); err != nil {
		return "", err
	}
	if err = atomicWrite(filepath.Join(store.dir, "secrets.json"), encrypted); err != nil {
		return "", err
	}
	if err = atomicWrite(filepath.Join(store.dir, "config.json"), config); err != nil {
		return "", err
	}
	if err = atomicWrite(filepath.Join(store.dir, "records.json"), recordsBytes); err != nil {
		return "", err
	}
	if err = atomicWrite(filepath.Join(store.dir, "bt-manage.json"), btBytes); err != nil {
		return "", err
	}
	store.unmatched = unmatched
	if target != "" {
		store.picked = ""
		err = store.move(target)
	}
	return store.dir, err
}

func (store *Storage) Dir() string { store.mu.Lock(); defer store.mu.Unlock(); return store.dir }

func (store *Storage) OpenDir() (string, error) {
	dir := store.Dir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	return dir, mygo.Shell.OpenPath(dir)
}

func (store *Storage) PickDir(ctx context.Context) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Directory: true, CreateDirectories: true, DefaultPath: store.Dir()})
	store.mu.Lock()
	defer store.mu.Unlock()
	store.picked = ""
	if len(paths) > 0 && err == nil {
		store.picked = paths[0]
	}
	return store.picked, err
}

var managed = regexp.MustCompile(`^(pending-torrents|covers|(config|secrets|records|bt-manage)\.json(\.broken-\d+(\.json)?)?)$`)

func containsPath(parent, child string) bool {
	relative, err := filepath.Rel(parent, child)
	return err == nil && (relative == "." || filepath.IsLocal(relative))
}

func (store *Storage) move(target string) error {
	if !filepath.IsAbs(target) {
		return errors.New("请使用绝对路径")
	}
	info, err := os.Lstat(filepath.Clean(target))
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&fs.ModeSymlink != 0 {
		return errors.New("请选择非链接的空目录")
	}
	source, err := filepath.EvalSymlinks(store.dir)
	if err != nil {
		return err
	}
	dest, err := filepath.EvalSymlinks(target)
	if err != nil {
		return err
	}
	if source == dest {
		return nil
	}
	if containsPath(source, dest) || containsPath(dest, source) {
		return errors.New("DATA_DIR_RELATED")
	}
	entries, err := os.ReadDir(dest)
	if err != nil {
		return err
	}
	if len(entries) > 0 {
		return errors.New("DATA_DIR_NOT_EMPTY")
	}
	expected := map[string][32]byte{}
	err = filepath.WalkDir(source, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || path == source {
			return err
		}
		rel, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		if !managed.MatchString(strings.Split(rel, string(filepath.Separator))[0]) {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		out := filepath.Join(dest, rel)
		if entry.IsDir() {
			return os.Mkdir(out, 0700)
		}
		if !entry.Type().IsRegular() {
			return errors.New("数据目录内存在链接或特殊文件，迁移已取消")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		expected[out] = sha256.Sum256(data)
		file, err := os.OpenFile(out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = bytes.NewReader(data).WriteTo(file)
		closeErr := file.Close()
		return errors.Join(err, closeErr)
	})
	if err != nil {
		return err
	}
	for path, hash := range expected {
		data, err := os.ReadFile(path)
		if err != nil || sha256.Sum256(data) != hash {
			return errors.New("数据校验失败，保留原目录")
		}
	}
	data, err := json.Marshal(locator{dest})
	if err != nil {
		return err
	}
	if err = atomicWrite(filepath.Join(store.root, "data-location.json"), data); err == nil {
		store.dir = dest
	}
	return err
}

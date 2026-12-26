package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func mustSucceed(test *testing.T, err error) {
	test.Helper()
	if err != nil {
		test.Fatal(err)
	}
}

func nodeCipher(test *testing.T, method string, input []byte) []byte {
	test.Helper()
	command := exec.Command("node", "--input-type=module", "-e", `
        import { readFileSync } from 'node:fs'
        import * as cipher from './src/shared/secrets-crypto.ts'
        process.stdout.write(JSON.stringify(cipher[process.argv[1]](JSON.parse(readFileSync(0, 'utf8')))))`, method)
	command.Stdin = bytes.NewReader(input)
	command.Stderr = os.Stderr
	result, err := command.Output()
	mustSucceed(test, err)
	return result
}

func TestElectronRoundTrip(test *testing.T) {
	dir := test.TempDir()
	store := &Storage{}
	mustSucceed(test, store.init(dir))
	config := []byte(`{"groups":[{"id":"flat","slug":"group"},{"id":"sub","sites":{"anibt":{"enabled":true}}}]}`)
	records := []byte(`[{"id":"rec","title":"未发布"}]`)
	btManaged := []byte(`[{"id":"bt1","title":"测试番剧"}]`)
	secrets := nodeCipher(test, "sealSecrets", []byte(`{"flat":"v1key","sub/anibt/username":"legacy@email","sub/anibt/password":"秘密","sub/mikan/apiToken":"mikanToken","sub/nyaa/cookies":"[{\"name\":\"stale\"}]"}`))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "config.json"), config, 0600))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "records.json"), records, 0600))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "bt-manage.json"), btManaged, 0600))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "secrets.json"), secrets, 0600))
	doc, err := store.Load()
	mustSucceed(test, err)
	groups := doc["groups"].([]any)
	flat := object(object(object(groups[0])["sites"])["anibt"])
	if flat["apiKey"] != "v1key" || flat["slug"] != "group" || flat["enabled"] != true {
		test.Fatal("legacy group not migrated")
	}
	if object(doc["anibtWebAccount"])["password"] != "秘密" {
		test.Fatal("web credentials not migrated")
	}
	_, err = store.Save(doc, "")
	mustSucceed(test, err)
	raw, err := store.read("config.json")
	mustSucceed(test, err)
	for _, value := range []string{"v1key", "mikanToken", "legacy@email", "秘密", "stale", "未发布", "测试番剧"} {
		if bytes.Contains(raw, []byte(value)) {
			test.Fatalf("unexpected value %q in config.json", value)
		}
	}
	recRaw, err := store.read("records.json")
	mustSucceed(test, err)
	if !bytes.Contains(recRaw, []byte("未发布")) {
		test.Fatal("lost record in records.json")
	}
	btRaw, err := store.read("bt-manage.json")
	mustSucceed(test, err)
	if !bytes.Contains(btRaw, []byte("测试番剧")) {
		test.Fatal("lost managed anime in bt-manage.json")
	}
	raw, err = store.read("secrets.json")
	mustSucceed(test, err)
	var values map[string]string
	mustSucceed(test, json.Unmarshal(nodeCipher(test, "openSecrets", raw), &values))
	if values["flat/anibt/apiKey"] != "v1key" || values["sub/mikan/apiToken"] != "mikanToken" || values["anibtWeb/username"] != "legacy@email" || values["sub/nyaa/cookies"] == "" {
		test.Fatal("Electron could not recover site credentials")
	}
}

func TestDamagedData(test *testing.T) {
	encoded, err := sealSecrets(map[string]string{"test": "value"})
	mustSucceed(test, err)
	var env envelope
	mustSucceed(test, json.Unmarshal(encoded, &env))
	env.Tag[0] ^= 1
	tampered, err := json.Marshal(env)
	mustSucceed(test, err)
	for _, sample := range [][]byte{tampered, []byte(`{}`), []byte(`{"iv":"!"}`), nil} {
		if _, err := openSecrets(sample); err == nil {
			test.Fatal("accepted broken secrets")
		}
	}
	dir := test.TempDir()
	store := &Storage{}
	mustSucceed(test, store.init(dir))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{`), 0600))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "secrets.json"), encoded, 0600))
	_, err = store.Load()
	mustSucceed(test, err)
	backups, err := filepath.Glob(filepath.Join(dir, "*.json.broken-*.json"))
	mustSucceed(test, err)
	if len(backups) != 2 {
		test.Fatal("original pair not retained")
	}
}

func TestMoveAndRetry(test *testing.T) {
	root, target := test.TempDir(), test.TempDir()
	store := &Storage{}
	mustSucceed(test, store.init(root))
	pool := &Torrents{storage: store}
	input := test.TempDir()
	file := Torrent{Name: "测试.TORRENT", Bytes: []byte{0, 4, 255}}
	path := filepath.Join(input, file.Name)
	other := filepath.Join(input, "ignored.txt")
	mustSucceed(test, os.WriteFile(path, file.Bytes, 0600))
	mustSucceed(test, os.WriteFile(other, file.Bytes, 0600))
	for _, paths := range [][]string{nil, {other}} {
		raw, err := json.Marshal(readFiles(paths))
		mustSucceed(test, err)
		if string(raw) != "[]" {
			test.Fatal("empty selection must return an array to the renderer")
		}
	}
	files := readFiles([]string{other, path, filepath.Join(input, "missing.torrent")})
	if len(files) != 1 || files[0].Name != file.Name || !bytes.Equal(files[0].Bytes, file.Bytes) {
		test.Fatal("file selection lost torrent contents or accepted an unrelated file")
	}
	token := pool.Add(files[0])
	mustSucceed(test, pool.Archive(token, "rec"))
	pool.Remove(token)
	if err := store.move(filepath.Join(root, "pending-torrents")); err == nil || err.Error() != "DATA_DIR_RELATED" {
		test.Fatal("nested destination accepted")
	}
	nonempty := test.TempDir()
	mustSucceed(test, os.WriteFile(filepath.Join(nonempty, "user.txt"), nil, 0600))
	if err := store.move(nonempty); err == nil || err.Error() != "DATA_DIR_NOT_EMPTY" {
		test.Fatal("nonempty destination accepted")
	}
	store.picked = target
	mustSucceed(test, os.MkdirAll(filepath.Join(root, "covers"), 0700))
	mustSucceed(test, os.WriteFile(filepath.Join(root, "covers", "sample.jpg"), []byte{0xff, 0xd8, 0xff, 0xd9}, 0600))
	_, err := store.Save(Document{
		"groups":          []any{},
		"records":         []any{Document{"id": "rec1", "title": "发布条目"}},
		"btManagedAnimes": []any{Document{"id": "bt1", "title": "管理番剧"}},
	}, target)
	mustSucceed(test, err)
	reopened := &Storage{}
	mustSucceed(test, reopened.init(root))
	targetInfo, err := os.Stat(target)
	mustSucceed(test, err)
	reopenedInfo, err := os.Stat(reopened.Dir())
	mustSucceed(test, err)
	if !os.SameFile(reopenedInfo, targetInfo) {
		test.Fatalf("data-location.json selected %q, want %q", reopened.Dir(), target)
	}
	if data, err := os.ReadFile(filepath.Join(target, "covers", "sample.jpg")); err != nil || len(data) != 4 {
		test.Fatal("covers directory not copied during migration")
	}
	migratedDoc, err := reopened.Load()
	mustSucceed(test, err)
	if len(migratedDoc["records"].([]any)) != 1 || len(migratedDoc["btManagedAnimes"].([]any)) != 1 {
		test.Fatal("split json files not copied during migration")
	}
	pool.storage = reopened
	data, err := pool.Restore("rec")
	mustSucceed(test, err)
	if !bytes.Equal(data, file.Bytes) {
		test.Fatal("retry bytes changed during migration")
	}
	mustSucceed(test, pool.RemoveArchive("rec"))
	original, err := os.ReadFile(path)
	mustSucceed(test, err)
	if !bytes.Equal(original, file.Bytes) {
		test.Fatal("archiving or retrying changed the source file")
	}
	_, err = os.Stat(filepath.Join(root, archivePath("rec")))
	mustSucceed(test, err)
	second := test.TempDir()
	mustSucceed(test, reopened.move(second))
	mustSucceed(test, reopened.init(root))
	actual, err := os.Stat(reopened.Dir())
	mustSucceed(test, err)
	want, err := os.Stat(second)
	mustSucceed(test, err)
	if !os.SameFile(actual, want) {
		test.Fatal("second relocation did not update the original locator")
	}
	if _, err = os.Stat(filepath.Join(second, "data-location.json")); !os.IsNotExist(err) {
		test.Fatal("locator copied into relocated data")
	}
}

func TestSelectDataRoot(test *testing.T) {
	preferred, legacy := test.TempDir(), test.TempDir()
	check := func(want string) {
		test.Helper()
		got, err := selectDataRoot(preferred, legacy)
		mustSucceed(test, err)
		if got != want {
			test.Fatalf("selected %q, want %q", got, want)
		}
	}
	check(preferred)
	mustSucceed(test, os.WriteFile(filepath.Join(legacy, "config.json"), []byte(`{}`), 0600))
	check(legacy)
	mustSucceed(test, os.WriteFile(filepath.Join(preferred, "data-location.json"), []byte(`{}`), 0600))
	check(preferred)
	test.Setenv("ABP_DATA_DIR", legacy)
	got, err := defaultDirectory()
	mustSucceed(test, err)
	if got != legacy {
		test.Fatal("ignored isolated data directory")
	}
}

func TestUnmatchedSecretsSurviveAutosave(test *testing.T) {
	for name, config := range map[string]string{
		"wrong type":     `{"groups":{}}`,
		"missing ID":     `{"groups":[{"name":"Anonymous"}]}`,
		"duplicate ID":   `{"groups":[{"id":"other"},{"id":"other"}]}`,
		"missing groups": `{"settings":{}}`,
	} {
		test.Run(name, func(test *testing.T) {
			root := test.TempDir()
			store := &Storage{}
			mustSucceed(test, store.init(root))
			encoded, err := sealSecrets(map[string]string{"unmatched/anibt/apiKey": "fixture", "legacy": "v1key"})
			mustSucceed(test, err)
			for filename, content := range map[string][]byte{"config.json": []byte(config), "secrets.json": encoded} {
				mustSucceed(test, os.WriteFile(filepath.Join(root, filename), content, 0600))
			}
			if _, err = store.Load(); err != nil {
				test.Fatal(err)
			}
			backups, err := filepath.Glob(filepath.Join(root, "*.json.broken-*.json"))
			mustSucceed(test, err)
			if len(backups) != 2 {
				test.Fatal("incomplete recovery pair")
			}
			for range 2 {
				_, err = store.Save(Document{"groups": []any{}}, "")
				mustSucceed(test, err)
				store = &Storage{}
				mustSucceed(test, store.init(root))
				_, err = store.Load()
				mustSucceed(test, err)
			}
			preserved, err := store.read("secrets.json")
			mustSucceed(test, err)
			values, err := openSecrets(preserved)
			mustSucceed(test, err)
			if values["unmatched/anibt/apiKey"] != "fixture" || values["legacy"] != "v1key" {
				test.Fatal("orphaned credentials lost during autosave")
			}
		})
	}
}

func TestDeletedGroupsDoNotRetainSecrets(test *testing.T) {
	store := &Storage{}
	mustSucceed(test, store.init(test.TempDir()))
	_, err := store.Save(Document{"groups": []any{Document{"id": "demo", "apiKey": "fixture"}}}, "")
	mustSucceed(test, err)
	_, err = store.Load()
	mustSucceed(test, err)
	_, err = store.Save(Document{"groups": []any{}}, "")
	mustSucceed(test, err)
	raw, err := store.read("secrets.json")
	mustSucceed(test, err)
	values, err := openSecrets(raw)
	mustSucceed(test, err)
	if values["demo/anibt/apiKey"] != "" || values["demo"] != "" {
		test.Fatal("explicit deletion retained credentials")
	}
}

func TestInvalidLocatorAndMigrationFailure(test *testing.T) {
	root, target := test.TempDir(), test.TempDir()
	store := &Storage{}
	for _, invalid := range []string{`{`, `{"directory":"relative"}`} {
		mustSucceed(test, os.WriteFile(filepath.Join(root, "data-location.json"), []byte(invalid), 0600))
		if store.init(root) == nil {
			test.Fatal("invalid locator accepted")
		}
	}
	mustSucceed(test, os.Remove(filepath.Join(root, "data-location.json")))
	mustSucceed(test, store.init(root))
	mustSucceed(test, os.WriteFile(filepath.Join(root, "config.json"), []byte(`{"groups":[]}`), 0600))
	linked, link := test.TempDir(), filepath.Join(root, "pending-torrents")
	if runtime.GOOS == "windows" {
		mustSucceed(test, exec.Command("node", "-e", `require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')`, linked, link).Run())
	} else {
		mustSucceed(test, os.Symlink(linked, link))
	}
	if store.move(link) == nil || store.Dir() != root {
		test.Fatal("accepted a directory link as migration destination")
	}
	entries, err := os.ReadDir(linked)
	mustSucceed(test, err)
	if len(entries) != 0 {
		test.Fatal("wrote to a linked destination before rejecting it")
	}
	if store.move(target) == nil || store.Dir() != root {
		test.Fatal("migration committed after encountering a link")
	}
	mustSucceed(test, store.init(root))
	if store.Dir() != root {
		test.Fatal("failed move changed persisted location")
	}
}

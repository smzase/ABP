package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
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
	config := []byte(`{"groups":[{"id":"flat","slug":"group"},{"id":"sub","sites":{"anibt":{"enabled":true}}}],"records":[{"id":"rec","title":"未发布"}]}`)
	secrets := nodeCipher(test, "sealSecrets", []byte(`{"flat":"v1key","sub/anibt/username":"legacy@email","sub/anibt/password":"秘密","sub/mikan/apiToken":"mikanToken","sub/nyaa/cookies":"[{\"name\":\"stale\"}]"}`))
	mustSucceed(test, os.WriteFile(filepath.Join(dir, "config.json"), config, 0600))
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
	for _, value := range []string{"v1key", "mikanToken", "legacy@email", "秘密", "stale"} {
		if bytes.Contains(raw, []byte(value)) {
			test.Fatal("unredacted credential in config")
		}
	}
	if !bytes.Contains(raw, []byte("未发布")) {
		test.Fatal("lost record")
	}
	raw, err = store.read("secrets.json")
	mustSucceed(test, err)
	var values map[string]string
	mustSucceed(test, json.Unmarshal(nodeCipher(test, "openSecrets", raw), &values))
	if values["flat/anibt/apiKey"] != "v1key" || values["sub/mikan/apiToken"] != "mikanToken" || values["anibtWeb/username"] != "legacy@email" || values["sub/nyaa/cookies"] != "" {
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
	file := Torrent{Name: "test.torrent", Bytes: []byte{0, 4, 255}}
	token := pool.Add(file)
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
	_, err := store.Save(Document{"groups": []any{}}, target)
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
	pool.storage = reopened
	data, err := pool.Restore("rec")
	mustSucceed(test, err)
	if !bytes.Equal(data, file.Bytes) {
		test.Fatal("retry bytes changed during migration")
	}
	mustSucceed(test, pool.RemoveArchive("rec"))
	_, err = os.Stat(filepath.Join(root, archivePath("rec")))
	mustSucceed(test, err)
}

//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"runtime"
)

func platformDirectory() (string, error) {
	base, err := os.UserConfigDir()
	if runtime.GOOS == "darwin" {
		return filepath.Join(base, "AniBT Publish"), err
	}
	return filepath.Join(base, "anibt-publish"), err
}

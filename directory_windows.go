package main

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func platformDirectory() (string, error) {
	documents, err := windows.KnownFolderPath(windows.FOLDERID_Documents, windows.KF_FLAG_DONT_VERIFY)
	if err != nil {
		return "", err
	}
	preferred := filepath.Join(documents, "AniBT Publish")
	home, err := os.UserHomeDir()
	if err != nil {
		return preferred, nil
	}
	return selectDataRoot(preferred, filepath.Join(home, "Documents", "AniBT Publish"))
}

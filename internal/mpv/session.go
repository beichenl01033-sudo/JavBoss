package mpv

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

var (
	sessionDirOnce sync.Once
	sessionDirPath string
	sessionDirErr  error
)

func sessionDir() (string, error) {
	sessionDirOnce.Do(func() {
		dir, err := os.MkdirTemp("", fmt.Sprintf("javboss-mpv-%d-", os.Getpid()))
		if err != nil {
			sessionDirErr = fmt.Errorf("create mpv session dir: %w", err)
			return
		}
		sessionDirPath = dir
	})
	return sessionDirPath, sessionDirErr
}

// playlistSidebarStatePath keeps sidebar width and visibility across app restarts,
// unlike the per-process session dir that holds generated mpv config.
func playlistSidebarStatePath() string {
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		stateDir := filepath.Join(dir, "JavBoss", "mpv")
		if err := os.MkdirAll(stateDir, 0o755); err == nil {
			return filepath.Join(stateDir, "playlist_sidebar.json")
		}
	}
	path, err := sessionPath("playlist_sidebar.json")
	if err != nil {
		return ""
	}
	return path
}

func sessionPath(elem ...string) (string, error) {
	dir, err := sessionDir()
	if err != nil {
		return "", err
	}
	parts := append([]string{dir}, elem...)
	return filepath.Join(parts...), nil
}

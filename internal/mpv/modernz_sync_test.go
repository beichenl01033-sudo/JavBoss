package mpv

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSyncModernZAssetCopiesSameSizeChanges(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "source", "modernz.conf")
	target := filepath.Join(dir, "config", "script-opts", "modernz.conf")
	if err := os.MkdirAll(filepath.Dir(source), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, content := range []string{"seekbarfg_color=#0A84FF\n", "seekbarfg_color=#FF5C7A\n"} {
		if err := os.WriteFile(source, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := syncModernZAsset(source, target); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(target)
		if err != nil || string(got) != content {
			t.Fatalf("target = %q, %v; want %q", got, err, content)
		}
	}
}

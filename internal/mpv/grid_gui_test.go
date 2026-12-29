package mpv

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// Opt in with JAVBOSS_TEST_MPV_GUI pointing to an MPV executable. The test opens
// four real windows, so it needs a desktop session.
func TestGridTilesWithRealMPVWindows(t *testing.T) {
	mpvPath := os.Getenv("JAVBOSS_TEST_MPV_GUI")
	if mpvPath == "" {
		t.Skip("set JAVBOSS_TEST_MPV_GUI for real grid windows")
	}
	if os.Getenv("JAVBOSS_GRID_GUI_CHILD") == "" {
		// The MPV path resolver caches its first result per process.
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		executable, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		command := exec.CommandContext(ctx, executable, "-test.run=^TestGridTilesWithRealMPVWindows$", "-test.v")
		command.Env = append(os.Environ(), "JAVBOSS_GRID_GUI_CHILD=1")
		output, err := command.CombinedOutput()
		if err != nil || !strings.Contains(string(output), "GRID_GUI_PASSED") {
			t.Fatalf("grid GUI test: %v\n%s", err, output)
		}
		return
	}

	dir := t.TempDir()
	clip := filepath.Join(dir, "clip.mkv")
	encode := exec.Command(mpvPath, "--no-config", "av://lavfi:testsrc2=size=640x360:rate=10", "--length=120", "--o="+clip, "--ovc=mpeg4", "--of=matroska")
	if output, err := encode.CombinedOutput(); err != nil {
		t.Fatalf("encode test clip: %v\n%s", err, output)
	}
	modernZ, err := filepath.Abs("../../modernz")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MPV_PATH", mpvPath)
	t.Setenv(modernZEnvDir, modernZ)
	previous := playerConfigProvider
	SetPlayerConfigProvider(func() (map[string]string, error) { return map[string]string{}, nil })
	t.Cleanup(func() { SetPlayerConfigProvider(previous) })

	items := make([]PlaylistItem, 6)
	for i := range items {
		items[i] = PlaylistItem{Path: clip, Title: fmt.Sprintf("clip %d", i+1), Options: PlayOptions{DataDir: dir, StartTimeSec: float64(i * 10)}}
	}
	tiles, err := PlayGrid(items, 0)
	t.Cleanup(StopGrid)
	if err != nil || tiles != 4 {
		t.Fatalf("PlayGrid = %d, %v", tiles, err)
	}
	activeGridMu.Lock()
	grid := activeGrid
	activeGridMu.Unlock()

	property := func(tile int, name string) any {
		raw, err := queryIPCCommand(grid.tiles[tile].ipcPath, []any{"get_property", name})
		if err != nil {
			return err
		}
		var value any
		_ = json.Unmarshal(raw, &value)
		return value
	}
	eventually := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(8 * time.Second)
		for time.Now().Before(deadline) {
			if ok() {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %s", what)
	}
	send := func(tile int, command ...any) {
		t.Helper()
		if err := runIPCCommand(grid.tiles[tile].ipcPath, command); err != nil {
			t.Fatalf("tile %d %v: %v", tile+1, command, err)
		}
	}

	for tile, count := range []float64{2, 2, 1, 1} {
		eventually(fmt.Sprintf("tile %d to load", tile+1), func() bool {
			// Audio is not checked here: the real cursor may already rest on a tile.
			return property(tile, "playlist-count") == count && property(tile, "border") == false
		})
	}
	// Wait for the watcher to learn each tile's OSD size before moving the pointer.
	eventually("OSD sizes", func() bool {
		grid.mu.Lock()
		defer grid.mu.Unlock()
		for _, tile := range grid.tiles {
			if tile.width <= 0 {
				return false
			}
		}
		return true
	})

	send(1, "mouse", 100, 100)
	eventually("tile 2 to play alone", func() bool {
		return property(1, "volume") == float64(grid.volume) && property(0, "mute") == true && property(3, "mute") == true
	})

	grid.mu.Lock()
	height := grid.tiles[1].height
	grid.mu.Unlock()
	send(1, "mouse", 3, int(height)-3)
	eventually("the centre to restore every tile", func() bool {
		for tile := 0; tile < 4; tile++ {
			if property(tile, "mute") != false || property(tile, "volume") != float64(grid.volume) {
				return false
			}
		}
		return true
	})

	send(2, "script-message", gridMessage, gridActionPause)
	eventually("every tile to pause", func() bool {
		for tile := 0; tile < 4; tile++ {
			if property(tile, "pause") != true {
				return false
			}
		}
		return true
	})
	send(2, "script-message", gridMessage, gridActionPause)
	eventually("every tile to resume", func() bool { return property(0, "pause") == false && property(3, "pause") == false })

	// Six clips deal 2, 2, 1, 1: the short tiles hold their only clip, and ← brings
	// every tile back to the first round.
	positions := func(want ...float64) func() bool {
		return func() bool {
			for tile, pos := range want {
				if property(tile, "playlist-pos") != pos {
					return false
				}
			}
			return true
		}
	}
	send(2, "keypress", "RIGHT")
	eventually("→ to step forward", positions(1, 1, 0, 0))
	eventually("read-ahead to follow the tiles", func() bool {
		grid.prefetch.mu.Lock()
		defer grid.prefetch.mu.Unlock()
		return slices.Equal(grid.prefetch.pos, []int{1, 1, 0, 0})
	})
	send(2, "keypress", "RIGHT")
	send(2, "keypress", "LEFT")
	eventually("← to undo the step past the end", positions(1, 1, 0, 0))
	send(2, "keypress", "LEFT")
	eventually("← to step back", positions(0, 0, 0, 0))

	send(2, "script-message", gridMessage, gridActionZoom)
	eventually("tile 3 to zoom", func() bool {
		return property(2, "fullscreen") == true && property(0, "pause") == true && property(2, "pause") == false &&
			property(2, "volume") == float64(grid.volume) && property(1, "mute") == true
	})
	send(2, "script-message", gridMessage, gridActionClose)
	eventually("escape to leave the zoom", func() bool {
		return property(2, "fullscreen") == false && property(0, "pause") == false
	})

	send(0, "script-message", gridMessage, gridActionClose)
	eventually("every tile to close", func() bool {
		activeGridMu.Lock()
		defer activeGridMu.Unlock()
		return activeGrid == nil
	})
	fmt.Println("GRID_GUI_PASSED")
}

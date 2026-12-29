package mpv

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func gridTestItems(count int) []PlaylistItem {
	items := make([]PlaylistItem, count)
	for i := range items {
		items[i] = PlaylistItem{Path: fmt.Sprintf("v%d.mp4", i), Title: fmt.Sprint(i)}
	}
	return items
}

func gridTitles(queue []PlaylistItem) []string {
	titles := make([]string, len(queue))
	for i, item := range queue {
		titles[i] = item.Title
	}
	return titles
}

func TestSplitGridQueuesDealsFromTheStartEntry(t *testing.T) {
	tests := []struct {
		name  string
		count int
		start int
		want  [][]string
	}{
		{"nine from the start", 9, 0, [][]string{{"0", "4", "8"}, {"1", "5"}, {"2", "6"}, {"3", "7"}}},
		{"rotated start", 6, 4, [][]string{{"4", "2"}, {"5", "3"}, {"0"}, {"1"}}},
		{"fewer than four tiles", 2, 1, [][]string{{"1"}, {"0"}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			queues, err := splitGridQueues(gridTestItems(test.count), test.start)
			if err != nil {
				t.Fatal(err)
			}
			got := make([][]string, len(queues))
			for i, queue := range queues {
				got[i] = gridTitles(queue)
			}
			if !reflect.DeepEqual(got, test.want) {
				t.Fatalf("queues = %v, want %v", got, test.want)
			}
		})
	}
	for _, bad := range []struct {
		items []PlaylistItem
		start int
	}{{nil, 0}, {gridTestItems(2), 2}, {gridTestItems(2), -1}, {[]PlaylistItem{{Path: " "}}, 0}} {
		if _, err := splitGridQueues(bad.items, bad.start); err == nil {
			t.Fatalf("splitGridQueues(%d items, %d) accepted invalid input", len(bad.items), bad.start)
		}
	}
}

func TestGridTileArgsPlaceCornersWithoutChrome(t *testing.T) {
	for index, geometry := range gridTileGeometries {
		args := strings.Join(gridTileArgs(index), " ")
		for _, want := range []string{"--geometry=" + geometry, "--border=no", "--keepaspect-window=no", "--force-window-position=yes", "--osd-playing-msg=", "--script-opt=playlist_sidebar-enabled=no"} {
			if !strings.Contains(args, want) {
				t.Fatalf("tile %d args %q lack %q", index, args, want)
			}
		}
	}
}

func TestGridInCenterUsesTheSharedCorner(t *testing.T) {
	const w, h, r = 960.0, 540.0, 30.0
	tests := []struct {
		index int
		x, y  float64
		want  bool
	}{
		{0, w - 10, h - 10, true},
		{0, 10, 10, false},
		{1, 10, h - 10, true},
		{1, w - 10, h - 10, false},
		{2, w - 5, 5, true},
		{3, 5, 5, true},
		{3, w, h, false},
		{0, w - 25, h - 25, false}, // outside the radius diagonally
	}
	for _, test := range tests {
		if got := gridInCenter(test.index, test.x, test.y, w, h, r); got != test.want {
			t.Fatalf("tile %d at (%v,%v): %v, want %v", test.index, test.x, test.y, got, test.want)
		}
	}
	if gridInCenter(0, 0, 0, 0, 0, r) {
		t.Fatal("unknown OSD size must not count as the centre")
	}
}

func TestGridDotASSDrawsAtTheCorner(t *testing.T) {
	ass := gridDotASS(960, 540, 14)
	if !strings.Contains(ass, `\pos(960.0,540.0)`) || !strings.Contains(ass, `\p1}m -14.0 0`) {
		t.Fatalf("unexpected dot: %s", ass)
	}
}

type gridCommandLog struct {
	mu      sync.Mutex
	entries []string
	paused  map[string]bool
	// Simulated playlists; tiles without a count answer like an unknown property.
	pos   map[string]int
	count map[string]int
}

func (l *gridCommandLog) run(ipcPath string, command []any) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, ipcPath+" "+strings.TrimSpace(fmt.Sprintln(command...)))
	if len(command) == 3 && command[0] == "set_property" && command[1] == "pause" {
		l.paused[ipcPath] = command[2].(bool)
	}
	if count, ok := l.count[ipcPath]; ok && len(command) == 1 {
		switch {
		case command[0] == "playlist-next" && l.pos[ipcPath] < count-1:
			l.pos[ipcPath]++
		case command[0] == "playlist-prev" && l.pos[ipcPath] > 0:
			l.pos[ipcPath]--
		}
	}
	return nil
}

func (l *gridCommandLog) query(ipcPath string, command []any) (json.RawMessage, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if count, ok := l.count[ipcPath]; ok && len(command) == 2 {
		switch command[1] {
		case "playlist-pos":
			return json.Marshal(l.pos[ipcPath])
		case "playlist-count":
			return json.Marshal(count)
		}
	}
	return json.Marshal(l.paused[ipcPath])
}
func (l *gridCommandLog) take() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	entries := l.entries
	l.entries = nil
	return entries
}

func newTestGrid(count int) (*gridSession, *gridCommandLog) {
	log := &gridCommandLog{paused: map[string]bool{}}
	grid := newGridSession(count)
	grid.run, grid.query = log.run, log.query
	grid.volume = 45
	for i := range grid.tiles {
		grid.tiles[i] = &gridTile{index: i, ipcPath: fmt.Sprintf("t%d", i), scale: 2, width: 1920, height: 1032}
	}
	return grid, log
}

func moveMouse(grid *gridSession, index int, x, y float64, hover bool) {
	raw, _ := json.Marshal(map[string]any{"x": x, "y": y, "hover": hover})
	grid.handleProperty(grid.tiles[index], "mouse-pos", raw)
}

func TestGridUsesTheConfiguredInitialVolume(t *testing.T) {
	previous := playerConfigProvider
	t.Cleanup(func() { SetPlayerConfigProvider(previous) })
	for _, tc := range []struct {
		raw  string
		want int
	}{{"35", 35}, {"0", 0}, {"", defaultVolume}, {"999", defaultVolume}} {
		SetPlayerConfigProvider(func() (map[string]string, error) {
			return map[string]string{playerVolumeConfigKey: tc.raw}, nil
		})
		if got := newGridSession(4).volume; got != tc.want {
			t.Fatalf("player_volume %q: grid volume = %d, want %d", tc.raw, got, tc.want)
		}
	}
}

func TestGridAudioFollowsThePointer(t *testing.T) {
	grid, log := newTestGrid(4)
	grid.applyAudio(gridAudioAllTiles)
	if got := log.take(); len(got) != 8 || !strings.Contains(strings.Join(got, "\n"), "t3 set_property volume 45") {
		t.Fatalf("initial audio: %v", got)
	}

	moveMouse(grid, 1, 400, 300, true)
	want := []string{
		"t0 set_property mute true",
		"t1 set_property mute false", "t1 set_property volume 45",
		"t2 set_property mute true",
		"t3 set_property mute true",
	}
	if got := log.take(); !reflect.DeepEqual(got, want) {
		t.Fatalf("solo tile 2:\n%v\nwant\n%v", got, want)
	}
	moveMouse(grid, 1, 420, 310, true)
	if got := log.take(); len(got) != 0 {
		t.Fatalf("moving inside the same tile resent audio: %v", got)
	}

	// The shared centre (inner corner of tile 2 is its bottom-left) restores all tiles.
	moveMouse(grid, 1, 20, 1020, true)
	if got := strings.Join(log.take(), "\n"); strings.Count(got, "volume 45") != 4 || strings.Contains(got, "mute true") {
		t.Fatalf("centre did not restore every tile:\n%s", got)
	}

	// A missed leave event must not keep an older tile soloed.
	moveMouse(grid, 0, 100, 100, true)
	moveMouse(grid, 2, 100, 100, true)
	if got := strings.Join(log.take(), "\n"); !strings.Contains(got, "t2 set_property volume 45") || !strings.Contains(got, "t0 set_property mute true") {
		t.Fatalf("newest hovered tile did not win:\n%s", got)
	}
	moveMouse(grid, 0, 100, 100, false)
	moveMouse(grid, 2, 100, 100, false)

	moveMouse(grid, 3, 900, 500, true)
	log.take()
	// Leaving the grid also restores every tile.
	moveMouse(grid, 3, 900, 500, false)
	if got := strings.Join(log.take(), "\n"); strings.Count(got, "volume 45") != 4 {
		t.Fatalf("leaving did not restore every tile:\n%s", got)
	}
}

func TestGridActionsApplyToEveryTileAndZoomPausesTheRest(t *testing.T) {
	grid, log := newTestGrid(4)
	log.paused["t2"] = true // already paused before zooming

	grid.handleAction(grid.tiles[0], gridActionPause)
	got := strings.Join(log.take(), "\n")
	for i := 0; i < 4; i++ {
		if !strings.Contains(got, fmt.Sprintf("t%d set_property pause true", i)) {
			t.Fatalf("pause did not reach tile %d:\n%s", i+1, got)
		}
	}
	for i := 0; i < 4; i++ {
		log.paused[fmt.Sprintf("t%d", i)] = i == 2
	}

	grid.handleAction(grid.tiles[1], gridActionZoom)
	got = strings.Join(log.take(), "\n")
	for _, want := range []string{"t1 set_property fullscreen true", "t1 set_property ontop true", "t0 set_property pause true", "t3 set_property pause true", "t1 set_property volume 45", "t0 set_property mute true"} {
		if !strings.Contains(got, want) {
			t.Fatalf("zoom lacks %q:\n%s", want, got)
		}
	}
	if grid.zoomed != 1 {
		t.Fatalf("zoomed = %d", grid.zoomed)
	}

	// While zoomed, keys act on the zoomed tile only; another tile cannot zoom.
	grid.handleAction(grid.tiles[1], gridActionNext)
	if got := log.take(); !reflect.DeepEqual(got, []string{"t1 playlist-next"}) {
		t.Fatalf("next while zoomed: %v", got)
	}
	grid.handleAction(grid.tiles[3], gridActionZoom)
	if got := log.take(); len(got) != 0 || grid.zoomed != 1 {
		t.Fatalf("second zoom changed state: %v zoomed=%d", got, grid.zoomed)
	}

	// Escape leaves the zoom first and restores each tile's own pause state.
	grid.handleAction(grid.tiles[1], gridActionClose)
	got = strings.Join(log.take(), "\n")
	for _, want := range []string{"t1 set_property fullscreen false", "t0 set_property pause false", "t2 set_property pause true", "t3 set_property pause false", "t2 set_property volume 45"} {
		if !strings.Contains(got, want) {
			t.Fatalf("unzoom lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "quit") || grid.zoomed != -1 {
		t.Fatalf("escape while zoomed closed the grid:\n%s", got)
	}

	grid.handleAction(grid.tiles[0], gridActionClose)
	if got := strings.Join(log.take(), "\n"); strings.Count(got, "quit") != 4 {
		t.Fatalf("escape did not close every tile:\n%s", got)
	}
}

func TestGridPreviousUndoesNextAcrossUnevenTiles(t *testing.T) {
	grid, log := newTestGrid(4)
	// Ten highlights dealt over four tiles: 3, 3, 2, 2 entries.
	log.pos = map[string]int{}
	log.count = map[string]int{"t0": 3, "t1": 3, "t2": 2, "t3": 2}
	positions := func() []int {
		log.mu.Lock()
		defer log.mu.Unlock()
		return []int{log.pos["t0"], log.pos["t1"], log.pos["t2"], log.pos["t3"]}
	}
	steps := []struct {
		action string
		want   []int
	}{
		{gridActionPrev, []int{0, 0, 0, 0}}, // nothing before the first round
		{gridActionNext, []int{1, 1, 1, 1}},
		{gridActionNext, []int{2, 2, 1, 1}}, // shorter tiles hold their last entry
		{gridActionNext, []int{2, 2, 1, 1}},
		{gridActionPrev, []int{2, 2, 1, 1}}, // undoes the step past every end
		{gridActionPrev, []int{1, 1, 1, 1}}, // all tiles back on the same round
		{gridActionPrev, []int{0, 0, 0, 0}},
	}
	for i, step := range steps {
		grid.handleAction(grid.tiles[0], step.action)
		if got := positions(); !reflect.DeepEqual(got, step.want) {
			t.Fatalf("step %d %s: positions %v, want %v", i+1, step.action, got, step.want)
		}
	}

	// While zoomed, previous acts on the zoomed tile only.
	grid.handleAction(grid.tiles[1], gridActionNext)
	grid.handleAction(grid.tiles[1], gridActionZoom)
	log.take()
	grid.handleAction(grid.tiles[1], gridActionPrev)
	if got := log.take(); !reflect.DeepEqual(got, []string{"t1 playlist-prev"}) {
		t.Fatalf("prev while zoomed: %v", got)
	}
}

func TestGridClosedTileLeavesTheRestPlaying(t *testing.T) {
	grid, log := newTestGrid(4)
	moveMouse(grid, 0, 100, 100, true)
	grid.handleAction(grid.tiles[0], gridActionZoom)
	log.take()

	grid.tileClosed(grid.tiles[0])
	got := strings.Join(log.take(), "\n")
	if grid.zoomed != -1 || strings.Contains(got, "t0 ") || strings.Count(got, "volume 45") != 3 {
		t.Fatalf("closing the zoomed tile:\n%s zoomed=%d", got, grid.zoomed)
	}
	grid.handleAction(grid.tiles[1], gridActionNext)
	if got := log.take(); len(got) != 3 {
		t.Fatalf("closed tile still targeted: %v", got)
	}
	if grid.soloed == math.MinInt {
		t.Fatal("audio was not reapplied")
	}
}

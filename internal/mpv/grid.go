package mpv

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"

	"javboss/internal/common/logging"
)

// The highlight grid plays up to four independent MPV processes tiled over the
// work area so they read as one 2×2 player. JavBoss coordinates them over IPC:
// audio follows the pointer, and a few keys act on every tile at once.

const (
	gridMaxTiles      = 4
	gridMessage       = "javboss-grid"
	gridOverlayID     = 4701
	gridCenterRadius  = 30 // logical pixels around the point where the tiles meet
	gridDotRadius     = 7
	gridObserveMouse  = 1
	gridObserveOSD    = 2
	gridObserveHiDPI  = 3
	gridObservePos    = 4
	gridActionPause   = "toggle-pause"
	gridActionNext    = "next"
	gridActionPrev    = "prev"
	gridActionClose   = "close"
	gridActionZoom    = "zoom"
	gridAudioAllTiles = -1
)

// Corner placements: percentage positions align the window to that edge of the
// work area, so four 50% tiles meet without gaps and leave the taskbar visible.
var gridTileGeometries = [gridMaxTiles]string{
	"50%x50%+0%+0%",
	"50%x50%+100%+0%",
	"50%x50%+0%+100%",
	"50%x50%+100%+100%",
}

// Keys bound in every tile. Runtime bindings replace the generated input.conf
// ones for these keys only; every other hotkey keeps working per tile.
var gridKeyBindings = [][2]string{
	{"SPACE", gridActionPause},
	{"RIGHT", gridActionNext},
	{"LEFT", gridActionPrev},
	{"ESC", gridActionClose},
	{"f", gridActionZoom},
	{"F", gridActionZoom},
	{"MBTN_LEFT_DBL", gridActionZoom},
}

var (
	activeGridMu sync.Mutex
	activeGrid   *gridSession
)

// PlayGrid plays items in up to four tiled MPV windows, dealing them out in
// turn from startIndex so neighbouring highlights land in different tiles. It
// returns the number of tiles opened and replaces any grid already open.
func PlayGrid(items []PlaylistItem, startIndex int) (int, error) {
	queues, err := splitGridQueues(items, startIndex)
	if err != nil {
		return 0, err
	}

	cancelFocusRestoreAttempts()
	rememberFocusRestoreOwner(0)
	stopActiveGrid()

	grid := newGridSession(len(queues))
	grid.prefetch = newGridPrefetcher(queues, warmGridEntry, gridPrefetchEligible)
	for index, queue := range queues {
		tile, err := startGridTile(index, queue)
		if err != nil {
			grid.stop()
			return 0, fmt.Errorf("start grid tile %d: %w", index+1, err)
		}
		grid.tiles[index] = tile
	}

	activeGridMu.Lock()
	activeGrid = grid
	activeGridMu.Unlock()

	grid.applyAudio(gridAudioAllTiles)
	for _, tile := range grid.tiles {
		go grid.watch(tile)
	}
	return len(queues), nil
}

// StopGrid closes the highlight grid, if one is open.
func StopGrid() {
	stopActiveGrid()
}

func stopActiveGrid() {
	activeGridMu.Lock()
	grid := activeGrid
	activeGrid = nil
	activeGridMu.Unlock()
	if grid != nil {
		grid.stop()
	}
}

func splitGridQueues(items []PlaylistItem, startIndex int) ([][]PlaylistItem, error) {
	if len(items) == 0 {
		return nil, errors.New("playlist is empty")
	}
	if startIndex < 0 || startIndex >= len(items) {
		return nil, errors.New("playlist start index is out of range")
	}
	for _, item := range items {
		if strings.TrimSpace(item.Path) == "" {
			return nil, errors.New("playlist path is empty")
		}
	}
	count := min(gridMaxTiles, len(items))
	queues := make([][]PlaylistItem, count)
	for offset := range items {
		item := items[(startIndex+offset)%len(items)]
		queues[offset%count] = append(queues[offset%count], item)
	}
	return queues, nil
}

func gridTileArgs(index int) []string {
	return []string{
		"--geometry=" + gridTileGeometries[index],
		"--border=no",
		"--keepaspect-window=no",
		"--force-window-position=yes",
		"--auto-window-resize=no",
		"--window-maximized=no",
		// Four start-up hints would cover the tiles; the sidebar would widen them.
		"--osd-playing-msg=",
		"--script-opt=playlist_sidebar-enabled=no",
		"--title=JavBoss " + strconv.Itoa(index+1) + "/4",
	}
}

func startGridTile(index int, queue []PlaylistItem) (*gridTile, error) {
	session := &playerSession{}
	session.mu.Lock()
	defer session.mu.Unlock()

	options := queue[0].Options
	options.StartTimeSec = 0
	options.WindowArgs = gridTileArgs(index)
	if err := session.ensureRunningLocked(options); err != nil {
		return nil, err
	}
	if err := session.playPlaylistLocked(queue, 0); err != nil {
		session.stopLocked()
		return nil, err
	}
	commands := [][]any{{"set_property", "idle", "no"}}
	for _, binding := range gridKeyBindings {
		commands = append(commands, []any{"keybind", binding[0], "script-message " + gridMessage + " " + binding[1]})
	}
	client, err := dialQuietIPCClient(session.ipcPath)
	if err != nil {
		session.stopLocked()
		return nil, err
	}
	defer client.Close()
	for _, command := range commands {
		if err := client.run(command); err != nil {
			session.stopLocked()
			return nil, err
		}
	}
	return &gridTile{index: index, session: session, ipcPath: session.ipcPath, scale: 1}, nil
}

type gridTile struct {
	index   int
	session *playerSession
	ipcPath string

	// Guarded by gridSession.mu.
	hover    bool
	inCenter bool
	// Order in which the pointer last entered this tile; the newest wins when a
	// missed leave event leaves two tiles marked as hovered.
	hoverSeq uint64
	width    float64
	height   float64
	scale    float64
	closed   bool
	// Whether the tile was paused before another tile was zoomed.
	pausedBeforeZoom bool
	// Next steps absorbed while already on the last entry; previous steps undo
	// these first so the tiles stay on the same round of the deal.
	skipsPastEnd int
}

type gridSession struct {
	mu       sync.Mutex
	tiles    []*gridTile
	soloed   int
	volume   int
	zoomed   int
	stopped  bool
	hoverSeq uint64
	// Command sinks; replaced in tests.
	run   func(ipcPath string, command []any) error
	query func(ipcPath string, command []any) (json.RawMessage, error)
	// Nil when nothing is read ahead, as in tests.
	prefetch *gridPrefetcher
}

func newGridSession(count int) *gridSession {
	_, _, volume, _, _ := loadConfiguredPlayerBaseSettings()
	return &gridSession{
		tiles:  make([]*gridTile, count),
		soloed: math.MinInt,
		volume: volume,
		zoomed: -1,
		run:    runIPCCommand,
		query:  queryIPCCommand,
	}
}

func (g *gridSession) stop() {
	g.prefetch.stop()
	g.mu.Lock()
	g.stopped = true
	tiles := append([]*gridTile(nil), g.tiles...)
	g.mu.Unlock()
	for _, tile := range tiles {
		if tile != nil {
			tile.session.Reset()
		}
	}
}

// watch follows one tile's pointer, OSD size and grid key messages until the
// tile closes.
func (g *gridSession) watch(tile *gridTile) {
	defer g.tileClosed(tile)
	client, err := dialIPCClient(tile.ipcPath)
	if err != nil {
		logging.Error("connect grid tile %d: %v", tile.index+1, err)
		return
	}
	defer client.Close()
	for id, property := range map[int]string{gridObserveMouse: "mouse-pos", gridObserveOSD: "osd-dimensions", gridObserveHiDPI: "display-hidpi-scale", gridObservePos: "playlist-pos"} {
		request, _ := json.Marshal(map[string]any{"command": []any{"observe_property", id, property}})
		if _, err := client.conn.Write(append(request, '\n')); err != nil {
			return
		}
	}
	reader := bufio.NewReader(client.conn)
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return
		}
		g.handleEvent(tile, line)
	}
}

type gridEvent struct {
	Event string          `json:"event"`
	Name  string          `json:"name"`
	Data  json.RawMessage `json:"data"`
	Args  []string        `json:"args"`
}

func (g *gridSession) handleEvent(tile *gridTile, line []byte) {
	var event gridEvent
	if err := json.Unmarshal(line, &event); err != nil {
		return
	}
	switch event.Event {
	case "property-change":
		g.handleProperty(tile, event.Name, event.Data)
	case "client-message":
		if len(event.Args) == 2 && event.Args[0] == gridMessage {
			g.handleAction(tile, event.Args[1])
		}
	}
}

func (g *gridSession) handleProperty(tile *gridTile, name string, data json.RawMessage) {
	switch name {
	case "mouse-pos":
		var pos struct {
			X, Y  float64
			Hover bool
		}
		if json.Unmarshal(data, &pos) != nil {
			return
		}
		g.mu.Lock()
		if pos.Hover && !tile.hover {
			g.hoverSeq++
			tile.hoverSeq = g.hoverSeq
		}
		tile.hover = pos.Hover
		tile.inCenter = pos.Hover && gridInCenter(tile.index, pos.X, pos.Y, tile.width, tile.height, gridCenterRadius*tile.scale)
		target := g.audioTargetLocked()
		g.mu.Unlock()
		g.applyAudio(target)
	case "osd-dimensions":
		var dims struct{ W, H float64 }
		if json.Unmarshal(data, &dims) != nil || dims.W <= 0 || dims.H <= 0 {
			return
		}
		g.mu.Lock()
		tile.width, tile.height = dims.W, dims.H
		g.mu.Unlock()
		g.drawCenterDot(tile)
	case "display-hidpi-scale":
		var scale float64
		if json.Unmarshal(data, &scale) != nil || scale <= 0 {
			return
		}
		g.mu.Lock()
		tile.scale = scale
		g.mu.Unlock()
		g.drawCenterDot(tile)
	case "playlist-pos":
		var pos int
		if json.Unmarshal(data, &pos) == nil {
			g.prefetch.moved(tile.index, pos)
		}
	}
}

// gridInCenter reports whether a point lies within radius of the tile corner
// that touches the other tiles.
func gridInCenter(index int, x, y, width, height, radius float64) bool {
	if width <= 0 || height <= 0 {
		return false
	}
	cornerX, cornerY := gridInnerCorner(index, width, height)
	return math.Hypot(x-cornerX, y-cornerY) <= radius
}

func gridInnerCorner(index int, width, height float64) (float64, float64) {
	x, y := 0.0, 0.0
	if index%2 == 0 {
		x = width
	}
	if index < 2 {
		y = height
	}
	return x, y
}

// audioTargetLocked returns the tile that should play alone, or
// gridAudioAllTiles. A zoomed tile always plays alone; otherwise the tile the
// pointer entered last does, unless the pointer rests on the shared centre or
// left the grid.
func (g *gridSession) audioTargetLocked() int {
	if g.zoomed >= 0 {
		return g.zoomed
	}
	var latest *gridTile
	for _, tile := range g.tiles {
		if tile != nil && !tile.closed && tile.hover && (latest == nil || tile.hoverSeq > latest.hoverSeq) {
			latest = tile
		}
	}
	if latest == nil || latest.inCenter {
		return gridAudioAllTiles
	}
	return latest.index
}

func (g *gridSession) applyAudio(target int) {
	g.mu.Lock()
	if g.stopped || target == g.soloed {
		g.mu.Unlock()
		return
	}
	g.soloed = target
	tiles := g.openTilesLocked()
	volume := g.volume
	g.mu.Unlock()
	for _, tile := range tiles {
		commands := gridAudioCommands(tile.index, target, volume)
		for _, command := range commands {
			if err := g.run(tile.ipcPath, command); err != nil {
				logging.Error("set grid tile %d audio: %v", tile.index+1, err)
			}
		}
	}
}

func gridAudioCommands(index, target, volume int) [][]any {
	switch {
	case target == gridAudioAllTiles, index == target:
		return [][]any{{"set_property", "mute", false}, {"set_property", "volume", volume}}
	default:
		return [][]any{{"set_property", "mute", true}}
	}
}

func (g *gridSession) openTilesLocked() []*gridTile {
	tiles := make([]*gridTile, 0, len(g.tiles))
	for _, tile := range g.tiles {
		if tile != nil && !tile.closed {
			tiles = append(tiles, tile)
		}
	}
	return tiles
}

// atPlaylistEnd reports whether the tile is on its last entry. Unknown state
// counts as not at the end so the step is still attempted.
func (g *gridSession) atPlaylistEnd(tile *gridTile) bool {
	property := func(name string) (int, bool) {
		raw, err := g.query(tile.ipcPath, []any{"get_property", name})
		var value int
		if err != nil || json.Unmarshal(raw, &value) != nil {
			return 0, false
		}
		return value, true
	}
	pos, okPos := property("playlist-pos")
	count, okCount := property("playlist-count")
	return okPos && okCount && pos >= count-1
}

func (g *gridSession) handleAction(origin *gridTile, action string) {
	g.mu.Lock()
	targets := g.openTilesLocked()
	if g.zoomed >= 0 {
		targets = []*gridTile{g.tiles[g.zoomed]}
	}
	g.mu.Unlock()

	switch action {
	case gridActionPause:
		raw, err := g.query(origin.ipcPath, []any{"get_property", "pause"})
		var paused bool
		if err != nil || json.Unmarshal(raw, &paused) != nil {
			return
		}
		for _, tile := range targets {
			g.runLogged(tile, []any{"set_property", "pause", !paused})
		}
	case gridActionNext:
		for _, tile := range targets {
			if g.atPlaylistEnd(tile) {
				// The last entry has no successor; keep playing it, but remember the
				// skip so the matching previous step leaves it here too.
				g.mu.Lock()
				tile.skipsPastEnd++
				g.mu.Unlock()
				continue
			}
			_ = g.run(tile.ipcPath, []any{"playlist-next"})
		}
	case gridActionPrev:
		for _, tile := range targets {
			g.mu.Lock()
			held := tile.skipsPastEnd > 0
			if held {
				tile.skipsPastEnd--
			}
			g.mu.Unlock()
			if !held {
				// The first entry has no predecessor; keep playing it.
				_ = g.run(tile.ipcPath, []any{"playlist-prev"})
			}
		}
	case gridActionClose:
		g.mu.Lock()
		zoomed := g.zoomed
		g.mu.Unlock()
		if zoomed >= 0 {
			g.toggleZoom(g.tiles[zoomed])
			return
		}
		for _, tile := range targets {
			_ = g.run(tile.ipcPath, []any{"quit"})
		}
	case gridActionZoom:
		g.toggleZoom(origin)
	}
}

// toggleZoom enlarges one tile to full screen and pauses the others, or
// returns to the grid and restores their previous pause states.
func (g *gridSession) toggleZoom(tile *gridTile) {
	g.mu.Lock()
	if g.zoomed >= 0 && g.zoomed != tile.index {
		g.mu.Unlock()
		return
	}
	zooming := g.zoomed < 0
	others := make([]*gridTile, 0, len(g.tiles))
	for _, other := range g.openTilesLocked() {
		if other != tile {
			others = append(others, other)
		}
	}
	g.mu.Unlock()

	if zooming {
		for _, other := range others {
			raw, err := g.query(other.ipcPath, []any{"get_property", "pause"})
			var paused bool
			if err == nil {
				_ = json.Unmarshal(raw, &paused)
			}
			g.mu.Lock()
			other.pausedBeforeZoom = paused
			g.mu.Unlock()
			g.runLogged(other, []any{"set_property", "pause", true})
		}
		g.runLogged(tile, []any{"set_property", "ontop", true})
		g.runLogged(tile, []any{"set_property", "fullscreen", true})
	} else {
		g.runLogged(tile, []any{"set_property", "fullscreen", false})
		g.runLogged(tile, []any{"set_property", "ontop", false})
		for _, other := range others {
			g.mu.Lock()
			paused := other.pausedBeforeZoom
			g.mu.Unlock()
			g.runLogged(other, []any{"set_property", "pause", paused})
		}
	}

	g.mu.Lock()
	if zooming {
		g.zoomed = tile.index
	} else {
		g.zoomed = -1
	}
	target := g.audioTargetLocked()
	g.mu.Unlock()
	g.applyAudio(target)
}

func (g *gridSession) runLogged(tile *gridTile, command []any) {
	if err := g.run(tile.ipcPath, command); err != nil {
		logging.Error("grid tile %d %v: %v", tile.index+1, command, err)
	}
}

// drawCenterDot marks the shared centre with a faint quarter circle in each
// tile; together the four quarters form one dot.
func (g *gridSession) drawCenterDot(tile *gridTile) {
	g.mu.Lock()
	width, height, scale := tile.width, tile.height, tile.scale
	g.mu.Unlock()
	if width <= 0 || height <= 0 {
		return
	}
	x, y := gridInnerCorner(tile.index, width, height)
	command := []any{"osd-overlay", gridOverlayID, "ass-events", gridDotASS(x, y, gridDotRadius*scale), int(width), int(height), 0, false, false}
	if err := g.run(tile.ipcPath, command); err != nil {
		logging.Error("draw grid centre in tile %d: %v", tile.index+1, err)
	}
}

func gridDotASS(x, y, radius float64) string {
	r := radius
	k := r * 0.5523 // cubic Bézier approximation of a quarter circle
	f := func(v float64) string { return strconv.FormatFloat(v, 'f', 1, 64) }
	path := fmt.Sprintf("m %s 0 b %s %s %s %s 0 %s b %s %s %s %s %s 0 b %s %s %s %s 0 %s b %s %s %s %s %s 0",
		f(-r), f(-r), f(-k), f(-k), f(-r), f(-r),
		f(k), f(-r), f(r), f(-k), f(r),
		f(r), f(k), f(k), f(r), f(r),
		f(-k), f(r), f(-r), f(k), f(-r))
	return fmt.Sprintf(`{\an7\pos(%s,%s)\bord0\shad0\1c&HFFFFFF&\1a&H99&\p1}%s{\p0}`, f(x), f(y), path)
}

func (g *gridSession) tileClosed(tile *gridTile) {
	g.mu.Lock()
	if tile.closed {
		g.mu.Unlock()
		return
	}
	tile.closed = true
	wasZoomed := g.zoomed == tile.index
	if wasZoomed {
		g.zoomed = -1
	}
	open := g.openTilesLocked()
	target := g.audioTargetLocked()
	g.soloed = math.MinInt // reapply audio to the remaining tiles
	g.mu.Unlock()

	if wasZoomed {
		for _, other := range open {
			g.mu.Lock()
			paused := other.pausedBeforeZoom
			g.mu.Unlock()
			g.runLogged(other, []any{"set_property", "pause", paused})
		}
	}
	g.prefetch.closed(tile.index)
	if len(open) == 0 {
		g.prefetch.stop()
		activeGridMu.Lock()
		if activeGrid == g {
			activeGrid = nil
		}
		activeGridMu.Unlock()
		return
	}
	g.applyAudio(target)
}

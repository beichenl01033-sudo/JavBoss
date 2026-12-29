package mpv

import (
	"context"
	"strconv"
	"sync"
	"time"

	"javboss/internal/common/logging"
	"javboss/internal/util"
)

// Switching to a highlight on a network share waits for the share to deliver
// the container index and the data at the start time (300-600 ms measured on
// SMB), while a local SSD answers in under 100 ms. Reading the same bytes ahead
// of time puts them in the OS file cache, so the switch costs about as much as
// a local one.
const (
	gridPrefetchRounds  = 5
	gridPrefetchWorkers = 2
	gridPrefetchSeconds = 5
	gridPrefetchTimeout = 30 * time.Second
)

type gridPrefetchKey struct {
	path  string
	start float64
}

func gridPrefetchKeyOf(item PlaylistItem) gridPrefetchKey {
	return gridPrefetchKey{path: item.Path, start: item.Options.StartTimeSec}
}

// gridPrefetcher reads ahead the entries around each tile's current one, the
// following rounds first, and each entry at most once per grid.
type gridPrefetcher struct {
	queues   [][]PlaylistItem
	warm     func(ctx context.Context, key gridPrefetchKey) error
	eligible func(path string) bool

	ctx    context.Context
	cancel context.CancelFunc
	wake   chan struct{}

	mu      sync.Mutex
	pos     []int                    // -1 once the tile has closed
	done    map[gridPrefetchKey]bool // warmed, in flight, or already played
	pending []gridPrefetchKey
	failed  bool
}

func newGridPrefetcher(queues [][]PlaylistItem, warm func(context.Context, gridPrefetchKey) error, eligible func(string) bool) *gridPrefetcher {
	ctx, cancel := context.WithCancel(context.Background())
	p := &gridPrefetcher{
		queues:   queues,
		warm:     warm,
		eligible: eligible,
		ctx:      ctx,
		cancel:   cancel,
		wake:     make(chan struct{}, 1),
		pos:      make([]int, len(queues)),
		done:     map[gridPrefetchKey]bool{},
	}
	for range gridPrefetchWorkers {
		go p.work()
	}
	return p
}

func (p *gridPrefetcher) stop() {
	if p != nil {
		p.cancel()
	}
}

// closed drops a tile's entries from the read-ahead.
func (p *gridPrefetcher) closed(tile int) {
	if p == nil || tile < 0 || tile >= len(p.queues) {
		return
	}
	p.mu.Lock()
	p.pos[tile] = -1
	p.pending = gridPrefetchOrder(p.queues, p.pos, p.done, p.eligible)
	p.mu.Unlock()
}

// moved records that a tile now plays entry pos and reorders the work around
// the new positions.
func (p *gridPrefetcher) moved(tile, pos int) {
	if p == nil || tile < 0 || tile >= len(p.queues) || pos < 0 || pos >= len(p.queues[tile]) {
		return
	}
	p.mu.Lock()
	if p.pos[tile] < 0 {
		p.mu.Unlock()
		return
	}
	p.pos[tile] = pos
	p.done[gridPrefetchKeyOf(p.queues[tile][pos])] = true
	p.pending = gridPrefetchOrder(p.queues, p.pos, p.done, p.eligible)
	p.mu.Unlock()
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

// gridPrefetchOrder lists the entries to read: round +1 of every tile, then
// +2 up to +gridPrefetchRounds, then -1 down to -gridPrefetchRounds.
func gridPrefetchOrder(queues [][]PlaylistItem, pos []int, done map[gridPrefetchKey]bool, eligible func(string) bool) []gridPrefetchKey {
	offsets := make([]int, 0, 2*gridPrefetchRounds)
	for d := 1; d <= gridPrefetchRounds; d++ {
		offsets = append(offsets, d)
	}
	for d := 1; d <= gridPrefetchRounds; d++ {
		offsets = append(offsets, -d)
	}
	seen := map[gridPrefetchKey]bool{}
	var order []gridPrefetchKey
	for _, d := range offsets {
		for tile, queue := range queues {
			if pos[tile] < 0 {
				continue
			}
			index := pos[tile] + d
			if index < 0 || index >= len(queue) {
				continue
			}
			key := gridPrefetchKeyOf(queue[index])
			if done[key] || seen[key] || !eligible(key.path) {
				continue
			}
			seen[key] = true
			order = append(order, key)
		}
	}
	return order
}

func (p *gridPrefetcher) next() (gridPrefetchKey, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.failed || len(p.pending) == 0 {
		return gridPrefetchKey{}, false
	}
	key := p.pending[0]
	p.pending = p.pending[1:]
	p.done[key] = true
	return key, true
}

func (p *gridPrefetcher) work() {
	for {
		key, ok := p.next()
		if !ok {
			select {
			case <-p.ctx.Done():
				return
			case <-p.wake:
				// Another worker may also have work now.
				select {
				case p.wake <- struct{}{}:
				default:
				}
				continue
			}
		}
		ctx, cancel := context.WithTimeout(p.ctx, gridPrefetchTimeout)
		err := p.warm(ctx, key)
		cancel()
		if p.ctx.Err() != nil {
			return
		}
		if err != nil {
			p.mu.Lock()
			logged := p.failed
			// Without FFmpeg every entry would fail the same way.
			p.failed = p.failed || isGridPrefetchUnavailable(err)
			p.mu.Unlock()
			if !logged {
				logging.Error("prefetch grid entry %s at %.1fs: %v", key.path, key.start, err)
			}
		}
	}
}

type gridPrefetchUnavailableError struct{ err error }

func (e gridPrefetchUnavailableError) Error() string { return "resolve ffmpeg: " + e.err.Error() }

func isGridPrefetchUnavailable(err error) bool {
	_, ok := err.(gridPrefetchUnavailableError)
	return ok
}

// warmGridEntry reads the container index and the first seconds from the
// entry's start, the data MPV needs to begin playing it, without decoding.
func warmGridEntry(ctx context.Context, key gridPrefetchKey) error {
	ffmpeg, err := util.ResolveFFmpegPath()
	if err != nil {
		return gridPrefetchUnavailableError{err}
	}
	return util.BackgroundCommandContext(ctx, ffmpeg, gridPrefetchArgs(key)...).Run()
}

func gridPrefetchArgs(key gridPrefetchKey) []string {
	return []string{
		"-hide_banner", "-loglevel", "error", "-nostdin",
		"-ss", strconv.FormatFloat(key.start, 'f', 3, 64),
		"-i", key.path,
		"-t", strconv.Itoa(gridPrefetchSeconds),
		"-map", "0:v?", "-map", "0:a?", "-c", "copy", "-f", "null", "-",
	}
}

// gridPrefetchEligible limits read-ahead to network shares; local disks
// already open an entry faster than the read would save.
func gridPrefetchEligible(path string) bool {
	return shouldStageClipLocally(path)
}

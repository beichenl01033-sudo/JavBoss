package mpv

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"javboss/internal/common/logging"
	"javboss/internal/playback"
)

type playlistEvent struct {
	Event   string          `json:"event"`
	EntryID int64           `json:"playlist_entry_id"`
	Name    string          `json:"name"`
	Data    json.RawMessage `json:"data"`
	Args    []string        `json:"args"`
}

const clipRequestProperty = "user-data/javboss/clip-request"

type playlistEvents struct {
	conn                    io.ReadWriteCloser
	mu                      sync.Mutex
	callbacks               map[int64]func()
	current                 func()
	viewCallbacks           map[int64]func()
	currentView             func()
	viewed                  bool
	loaded                  bool
	counted                 bool
	watch                   watchClock
	reporters               map[int64]func() *playback.Reporter
	reporter                *playback.Reporter
	finished                []*playback.Reporter
	covers                  *playlistCovers
	dock                    *windowDock
	done                    chan struct{}
	endpoint                string
	entryID                 int64
	subtitles               map[int64]SubtitleResolver
	subtitleSavers          map[int64]SubtitleOffsetSaver
	subtitleSelectionSavers map[int64]SubtitleSelectionSaver
	subtitleSaveDone        chan struct{}
	subtitleCancel          context.CancelFunc
	subtitleContext         context.Context
	rotationEntries         map[int64]playlistRotation
	videoRotations          map[int64]int
	rotation                int
	rotationSaveDone        chan struct{}
}

var playlistWatchers sync.WaitGroup
var independentEventWatchers sync.WaitGroup

func newPlaylistEvents(endpoint string) (*playlistEvents, error) {
	conn, err := dialMPVIPC(endpoint, ipcCommandTimeout)
	if err != nil {
		return nil, err
	}
	// Complete a request on this connection before loading any media, ensuring
	// the event client exists before the first start-file event is generated.
	if c, ok := conn.(interface{ SetDeadline(time.Time) error }); ok {
		_ = c.SetDeadline(time.Now().Add(ipcCommandTimeout))
	}
	if err := json.NewEncoder(conn).Encode(ipcRequest{Command: []any{"get_property", "idle"}, RequestID: 1}); err != nil {
		conn.Close()
		return nil, err
	}
	reader := bufio.NewReader(conn)
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			conn.Close()
			return nil, fmt.Errorf("connect playlist event listener: %w", err)
		}
		var response ipcResponse
		if json.Unmarshal(line, &response) == nil && response.RequestID == 1 {
			break
		}
	}
	if c, ok := conn.(interface{ SetDeadline(time.Time) error }); ok {
		_ = c.SetDeadline(time.Time{})
	}
	// Only explicit pauses and EOF stop an already started video's clock.
	for i, name := range []string{"pause", "eof-reached", clipRequestProperty, playlistCoverRequestProperty, windowDockRequestProperty} {
		if err := json.NewEncoder(conn).Encode(ipcRequest{Command: []any{"observe_property", i + 1, name}, RequestID: int64(i + 2)}); err != nil {
			conn.Close()
			return nil, err
		}
	}
	events := &playlistEvents{conn: conn, done: make(chan struct{}), dock: newWindowDock(endpoint), endpoint: endpoint}
	playlistWatchers.Add(1)
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-events.done:
				return
			case <-ticker.C:
				events.mu.Lock()
				events.watch.advance(time.Now())
				if events.reporter != nil {
					events.reporter.Observe(events.watch.total.Milliseconds())
				}
				view := events.viewCallbackLocked()
				events.mu.Unlock()
				if view != nil {
					go runPlaylistCallback(view)
				}
			}
		}
	}()
	go func() {
		defer playlistWatchers.Done()
		defer close(events.done)
		defer conn.Close()
		defer events.setPlaylistCovers(nil)
		defer events.dock.cancel()
		defer func() {
			events.mu.Lock()
			if events.subtitleCancel != nil {
				events.subtitleCancel()
			}
			events.watch.advance(time.Now())
			events.checkpoint(true)
			finished := events.finished
			savesDone := events.subtitleSaveDone
			rotationsDone := events.rotationSaveDone
			events.mu.Unlock()
			for _, reporter := range finished {
				reporter.Wait()
			}
			if savesDone != nil {
				<-savesDone
			}
			if rotationsDone != nil {
				<-rotationsDone
			}
		}()
		for {
			line, err := reader.ReadBytes('\n')
			if err != nil {
				return
			}
			var event playlistEvent
			if json.Unmarshal(line, &event) == nil {
				if callback := events.handle(event); callback != nil {
					// Database/network updates must not block MPV's event stream.
					go runPlaylistCallback(callback)
				}
			}
		}
	}()
	return events, nil
}

// highlightViewThreshold is how long an entry must play, unpaused, to count as
// a view; skipping on before then does not count.
const highlightViewThreshold = 5 * time.Second

func runPlaylistCallback(callback func()) {
	defer func() {
		if value := recover(); value != nil {
			logging.Error("playlist playback callback panicked: %v", value)
		}
	}()
	callback()
}

func (e *playlistEvents) setViewCallbacks(callbacks map[int64]func()) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.viewCallbacks = callbacks
}

// viewCallbackLocked returns the current entry's view callback once it has
// played for highlightViewThreshold, and nil before then or after it fired.
func (e *playlistEvents) viewCallbackLocked() func() {
	if e.currentView == nil || e.viewed || e.watch.total < highlightViewThreshold {
		return nil
	}
	e.viewed = true
	return e.currentView
}

func (e *playlistEvents) close() {
	if e.dock != nil {
		e.dock.cancel()
	}
	e.setPlaylistCovers(nil)
	_ = e.conn.Close()
	if e.done != nil {
		<-e.done
	}
}

func (e *playlistEvents) setPlaylistCovers(covers *playlistCovers) {
	if e == nil {
		return
	}
	e.mu.Lock()
	old := e.covers
	e.covers = covers
	e.mu.Unlock()
	if old != nil {
		old.cancel()
	}
}

func (e *playlistEvents) setWatchReporters(reporters map[int64]func() *playback.Reporter) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.reporters = reporters
}

// checkpoint is called under mu; Reporter.Update only coalesces in memory.
func (e *playlistEvents) checkpoint(final bool) {
	if e.reporter == nil {
		return
	}
	e.reporter.Update(e.watch.total.Milliseconds(), final)
	if final {
		// A reusable player can live indefinitely; retain only pending tail writes.
		pending := make([]*playback.Reporter, 0, len(e.finished)+1)
		for _, reporter := range e.finished {
			if !reporter.Finished() {
				pending = append(pending, reporter)
			}
		}
		e.finished = pending
		e.finished = append(e.finished, e.reporter)
		e.reporter = nil
	}
}

func (e *playlistEvents) setCallbacks(callbacks map[int64]func()) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.callbacks = callbacks
}

func (e *playlistEvents) handle(event playlistEvent) func() {
	return e.handleAt(event, time.Now())
}

func (e *playlistEvents) handleAt(event playlistEvent, now time.Time) func() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.watch.advance(now)
	wasActive := e.watch.active()
	var view func()
	switch event.Event {
	case "client-message":
		if len(event.Args) > 0 && event.Args[0] == "javboss-subtitle-selection" {
			return e.subtitleSelectionCallback(event.Args)
		}
		if len(event.Args) > 0 && event.Args[0] == "javboss-subtitle-load" {
			return e.subtitleLoadRequest(event.Args)
		}
		if len(event.Args) == 1 && event.Args[0] == rotateMessage {
			return e.rotateCallback()
		}
		return e.subtitleSaveCallback(event.Args)
	case "start-file":
		if e.subtitleCancel != nil {
			e.subtitleCancel()
			e.subtitleCancel = nil
		}
		e.entryID = event.EntryID
		e.checkpoint(true)
		e.watch.total = 0
		e.watch.ready = false
		if factory := e.reporters[event.EntryID]; factory != nil {
			e.reporter = factory()
		}
		e.current = e.callbacks[event.EntryID]
		e.currentView, e.viewed = e.viewCallbacks[event.EntryID], false
		e.loaded, e.counted = false, false
	case "file-loaded":
		e.loaded = true
		subtitles, rotation := e.subtitleCallback(), e.rotationLoadCallback()
		if subtitles == nil || rotation == nil {
			if subtitles != nil {
				return subtitles
			}
			return rotation
		}
		return func() {
			rotation()
			subtitles()
		}
	case "playback-restart":
		e.watch.ready = e.loaded
		// This event also occurs on seeks and buffering recovery. Only count
		// the first one after a file has successfully loaded.
		if e.loaded && !e.counted {
			e.counted = true
			return e.current
		}
	case "end-file":
		if e.subtitleCancel != nil {
			e.subtitleCancel()
			e.subtitleCancel = nil
		}
		// The once-a-second check may not have run since the threshold passed.
		view = e.viewCallbackLocked()
		e.currentView = nil
		e.checkpoint(true)
		e.watch.ready = false
		e.current = nil
		e.loaded = false
	case "property-change":
		if event.Name == windowDockRequestProperty {
			if e.dock != nil {
				return func() { e.dock.request(event.Data) }
			}
			return nil
		}
		if event.Name == playlistCoverRequestProperty {
			covers := e.covers
			if covers != nil {
				return func() { covers.request(event.Data) }
			}
			return nil
		}
		if event.Name == clipRequestProperty {
			var raw string
			if json.Unmarshal(event.Data, &raw) == nil && strings.TrimSpace(raw) != "" {
				return func() {
					if err := submitClipRequestJSON(raw); err != nil {
						logging.Error("submit clip task: %v", err)
					}
				}
			}
			return nil
		}
		var value bool
		if json.Unmarshal(event.Data, &value) == nil && string(event.Data) != "null" {
			switch event.Name {
			case "pause":
				e.watch.paused = value
			case "eof-reached":
				e.watch.ended = value
			}
		}
	}
	if wasActive && !e.watch.active() {
		e.checkpoint(false)
	}
	return view
}

func (e *playlistEvents) setSubtitles(resolvers map[int64]SubtitleResolver, savers map[int64]SubtitleOffsetSaver, enabledSavers map[int64]SubtitleSelectionSaver) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.subtitles = resolvers
	e.subtitleSavers = savers
	e.subtitleSelectionSavers = enabledSavers
}

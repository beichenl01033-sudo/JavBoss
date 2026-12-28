package mpv

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"javboss/internal/common/logging"
	"javboss/internal/playback"
)

const playbackScreenshotTemplate = "mpv_%wH-%wM-%wS.%wT"

const (
	ipcCommandTimeout = 5 * time.Second
	ipcReadyTimeout   = 5 * time.Second

	darwinAfterLoadWindowRestoreDelay = 150 * time.Millisecond
)

type PlayOptions struct {
	Cover                   PlaylistCoverResolver
	NewWatchReporter        func() *playback.Reporter
	DataDir                 string
	VideoID                 int64
	StartTimeSec            float64
	EnableNetworkThumbnail  bool
	HighlightMode           bool
	HighlightPreviewSeconds float64
	HighlightLeadSeconds    float64
	Title                   string
	ResolveSubtitle         SubtitleResolver
	SaveSubtitleOffset      SubtitleOffsetSaver
	SaveSubtitleSelection   SubtitleSelectionSaver
	Rotation                int
	SaveRotation            RotationSaver
	// WindowArgs are extra MPV options that place a new player window, such as
	// a highlight grid tile. They only apply when a process starts.
	WindowArgs []string
}

// PlaylistItem describes one file in an MPV playlist.
type PlaylistItem struct {
	Path      string
	Title     string
	Options   PlayOptions
	Highlight *PlaylistHighlight
	Cover     PlaylistCoverResolver
	// OnStarted runs once per successful playback of this entry, including replays.
	OnStarted func()
	// OnViewed runs once per playback of this entry after it has played, unpaused,
	// for highlightViewThreshold, so skipped entries do not count.
	OnViewed func()
}

// PlaylistHighlight identifies a point, even when several entries load the same
// video path. Native playlist entry IDs keep titles, seeks and selection distinct.
type PlaylistHighlight struct {
	VideoID    int64   `json:"video_id"`
	VideoTitle string  `json:"video_title"`
	Time       float64 `json:"time"`
	Label      string  `json:"label"`
	Number     int     `json:"number"`
}

type playerSession struct {
	mu      sync.Mutex
	cmd     *exec.Cmd
	process *playerProcess
	ipcPath string
	events  *playlistEvents
}

type ipcRequest struct {
	Command   []any `json:"command"`
	RequestID int64 `json:"request_id"`
}

type ipcResponse struct {
	Error     string          `json:"error"`
	Data      json.RawMessage `json:"data"`
	RequestID int64           `json:"request_id"`
}

type ipcResponseError struct {
	command string
	message string
}

func (e *ipcResponseError) Error() string {
	return fmt.Sprintf("mpv ipc command %s failed: %s", e.command, e.message)
}

var (
	defaultSession     playerSession
	nextIPCRequestID   atomic.Int64
	nextIPCSessionID   atomic.Int64
	dialMPVIPCOverride func(path string, timeout time.Duration) (io.ReadWriteCloser, error)
)

// PlayVideo launches mpv to play the given file path.
func PlayVideo(path string, options PlayOptions) error {
	if options.NewWatchReporter != nil || options.Cover != nil || options.ResolveSubtitle != nil || options.SaveSubtitleOffset != nil || options.SaveSubtitleSelection != nil || options.SaveRotation != nil {
		return PlayPlaylist([]PlaylistItem{{Path: path, Title: options.Title, Options: options, Cover: options.Cover}})
	}
	cancelFocusRestoreAttempts()
	rememberFocusRestoreOwner(0)
	if !loadConfiguredPlayerReuseWindow() {
		return playVideoInNewProcess(path, options)
	}
	return defaultSession.PlayVideo(path, options)
}

// PlayPlaylist opens the files in one MPV window in the order provided.
func PlayPlaylist(items []PlaylistItem) error {
	return PlayPlaylistFrom(items, 0)
}

// PlayPlaylistFrom opens the files in one MPV window and starts at startIndex.
func PlayPlaylistFrom(items []PlaylistItem, startIndex int) error {
	if len(items) == 0 {
		return errors.New("playlist is empty")
	}
	if startIndex < 0 || startIndex >= len(items) {
		return errors.New("playlist start index is out of range")
	}
	for _, item := range items {
		if strings.TrimSpace(item.Path) == "" {
			return errors.New("playlist path is empty")
		}
	}

	cancelFocusRestoreAttempts()
	rememberFocusRestoreOwner(0)
	if !loadConfiguredPlayerReuseWindow() {
		return playPlaylistInNewProcess(items, startIndex)
	}
	return defaultSession.PlayPlaylistFrom(items, startIndex)
}

func ResetPlayerSession() {
	defaultSession.Reset()
}

func playVideoInNewProcess(path string, options PlayOptions) error {
	cmd, ipcPath, err := buildOneShotCommand(path, options)
	if err != nil {
		return err
	}
	logging.Info("play video command: %v", cmd.Args)
	if _, err := playerProcesses.start(cmd, ipcPath); err != nil {
		return fmt.Errorf("play video: %w", err)
	}
	startIndependentPlayerEvents(ipcPath)
	focusStartedProcessWindow(cmd.Process.Pid, "play video")
	return nil
}

func startIndependentPlayerEvents(ipcPath string) {
	independentEventWatchers.Add(1)
	go func() {
		defer independentEventWatchers.Done()
		watchIndependentPlayerEvents(ipcPath)
	}()
}

func watchIndependentPlayerEvents(ipcPath string) {
	if err := waitForIPCReady(ipcPath); err != nil {
		logging.Error("start independent mpv event listener: %v", err)
		return
	}
	events, err := newPlaylistEvents(ipcPath)
	if err != nil {
		logging.Error("connect independent mpv event listener: %v", err)
		return
	}
	<-events.done
}

func playPlaylistInNewProcess(items []PlaylistItem, startIndex int) error {
	// Each launch owns its own IPC session, independent of the reusable player.
	s := &playerSession{}
	s.mu.Lock()
	defer s.mu.Unlock()
	baseOptions := items[0].Options
	baseOptions.StartTimeSec = 0
	if err := s.ensureRunningLocked(baseOptions); err != nil {
		return err
	}
	if err := s.playPlaylistLocked(items, startIndex); err != nil {
		s.stopLocked()
		return err
	}
	// Stay idle while populating the queue, then restore normal one-shot exit behavior.
	if err := runIPCCommand(s.ipcPath, []any{"set_property", "idle", "no"}); err != nil {
		s.stopLocked()
		return err
	}
	focusStartedProcessWindow(s.cmd.Process.Pid, "play playlist")
	return nil
}

func (s *playerSession) PlayVideo(path string, options PlayOptions) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if err := s.ensureRunningLocked(options); err != nil {
			return err
		}
		if err := s.playVideoLocked(path, options); err != nil {
			lastErr = err
			if isIPCResponseError(err) {
				return err
			}
			logging.Error("mpv ipc playback failed, restarting player: %v", err)
			s.stopLocked()
			continue
		}
		if s.cmd != nil && s.cmd.Process != nil {
			focusStartedProcessWindow(s.cmd.Process.Pid, "play video")
		}
		return nil
	}
	if lastErr != nil {
		return fmt.Errorf("play video: %w", lastErr)
	}
	return errors.New("play video failed")
}

func (s *playerSession) PlayPlaylist(items []PlaylistItem) error {
	return s.PlayPlaylistFrom(items, 0)
}

func (s *playerSession) PlayPlaylistFrom(items []PlaylistItem, startIndex int) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if err := s.ensureRunningLocked(items[0].Options); err != nil {
			return err
		}
		if err := s.playPlaylistLocked(items, startIndex); err != nil {
			lastErr = err
			if isIPCResponseError(err) {
				return err
			}
			logging.Error("mpv ipc playlist playback failed, restarting player: %v", err)
			s.stopLocked()
			continue
		}
		if s.cmd != nil && s.cmd.Process != nil {
			focusStartedProcessWindow(s.cmd.Process.Pid, "play playlist")
		}
		return nil
	}
	if lastErr != nil {
		return fmt.Errorf("play playlist: %w", lastErr)
	}
	return errors.New("play playlist failed")
}

func (s *playerSession) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.stopLocked()
}

func (s *playerSession) ensureRunningLocked(options PlayOptions) error {
	if s.process != nil && s.process.running() && s.ipcPath != "" {
		return nil
	}

	// Reusable processes have no global seek position. Both single-video and
	// playlist loads supply start positions as file-local options.
	options.StartTimeSec = 0
	cmd, ipcPath, err := buildCommandWithIPC("", options)
	if err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		_ = os.Remove(ipcPath)
	}

	logging.Info("play video command: %v", cmd.Args)
	process, err := playerProcesses.start(cmd, ipcPath)
	if err != nil {
		return fmt.Errorf("play video: %w", err)
	}

	s.cmd = cmd
	s.process = process
	s.ipcPath = ipcPath
	if runtime.GOOS != "darwin" {
		focusStartedProcessWindow(cmd.Process.Pid, "play video")
	}

	go s.waitForExit(process)

	if err := waitForIPCReady(ipcPath); err != nil {
		s.stopLocked()
		return err
	}
	s.events, err = newPlaylistEvents(ipcPath)
	if err != nil {
		s.stopLocked()
		return err
	}
	return nil
}

func (s *playerSession) waitForExit(process *playerProcess) {
	<-process.done

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.process == process {
		if s.events != nil {
			s.events.close()
			s.events = nil
		}
		if runtime.GOOS != "windows" && s.ipcPath != "" {
			_ = os.Remove(s.ipcPath)
		}
		s.cmd = nil
		s.process = nil
		s.ipcPath = ""
	}
}

func (s *playerSession) stopLocked() {
	if s.events != nil {
		s.events.close()
		s.events = nil
	}
	process := s.process
	ipcPath := s.ipcPath
	s.cmd = nil
	s.process = nil
	s.ipcPath = ""

	if process != nil {
		process.close(playerShutdownTimeout)
	}
	if runtime.GOOS != "windows" && ipcPath != "" {
		_ = os.Remove(ipcPath)
	}
}

func (s *playerSession) playVideoLocked(path string, options PlayOptions) error {
	s.events.setPlaylistCovers(nil)
	if err := runIPCCommand(s.ipcPath, []any{"set_property", "user-data/javboss/playlist-visuals", map[string]any{}}); err != nil {
		return err
	}
	if err := runIPCCommand(s.ipcPath, []any{"set_property", "user-data/javboss/highlight-playback", map[string]any{"enabled": false}}); err != nil {
		return err
	}
	if err := runIPCCommand(s.ipcPath, []any{"set_property", "user-data/javboss/playlist-highlights", map[string]any{}}); err != nil {
		return err
	}
	commands, err := buildBeforeLoadCommands(options)
	if err != nil {
		return err
	}
	client, err := dialQuietIPCClient(s.ipcPath)
	if err != nil {
		return err
	}
	defer client.Close()
	for _, command := range commands {
		if err := client.run(command); err != nil {
			if isIPCResponseError(err) && isOptionalBeforeLoadCommand(command) {
				logging.Error("optional mpv ipc command ignored: %v", err)
				continue
			}
			return err
		}
	}
	// Screenshot settings must be file-local: unloading a playlist entry restores
	// its previous settings, including any directory set before loadfile.
	loadCommand, err := buildLoadFileCommand(path, options)
	if err != nil {
		return err
	}
	if err := client.run(loadCommand); err != nil {
		return err
	}
	if !shouldRestoreWindowBeforeLoad() {
		time.Sleep(darwinAfterLoadWindowRestoreDelay)
	}
	for _, command := range buildAfterLoadCommands() {
		if err := client.run(command); err != nil {
			if isOptionalPlaybackCommand(command) {
				logging.Error("optional mpv ipc command ignored: %v", err)
				continue
			}
			return err
		}
	}
	return nil
}

func (s *playerSession) playPlaylistLocked(items []PlaylistItem, startIndex int) error {
	if startIndex < 0 || startIndex >= len(items) {
		return errors.New("playlist start index is out of range")
	}
	s.events.setPlaylistCovers(nil)
	if err := runIPCCommand(s.ipcPath, []any{"set_property", "user-data/javboss/playlist-visuals", map[string]any{}}); err != nil {
		return err
	}
	commands, err := buildBeforeLoadCommands(items[0].Options)
	if err != nil {
		return err
	}
	client, err := dialQuietIPCClient(s.ipcPath)
	if err != nil {
		return err
	}
	defer client.Close()
	for _, command := range commands {
		if err := client.run(command); err != nil {
			if isIPCResponseError(err) && isOptionalBeforeLoadCommand(command) {
				logging.Error("optional mpv ipc command ignored: %v", err)
				continue
			}
			return err
		}
	}
	// Register titles and playback callbacks before any new entry starts.
	if err := client.run([]any{"stop"}); err != nil {
		return err
	}
	if err := client.run([]any{"playlist-clear"}); err != nil {
		return err
	}
	mode := items[startIndex].Options
	if err := runIPCCommand(s.ipcPath, []any{"set_property", "user-data/javboss/highlight-playback", map[string]any{
		"enabled": mode.HighlightMode, "preview_seconds": mode.HighlightPreviewSeconds, "lead_seconds": mode.HighlightLeadSeconds,
	}}); err != nil {
		return err
	}
	for _, item := range items {
		command, err := buildPlaylistLoadFileCommand(item, "append")
		if err != nil {
			return err
		}
		if err := client.run(command); err != nil {
			return err
		}
	}
	data, err := client.query([]any{"get_property", "playlist"})
	if err != nil {
		return err
	}
	var entries []struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(data, &entries); err != nil {
		return fmt.Errorf("read playlist entries: %w", err)
	}
	if len(entries) != len(items) {
		return errors.New("playlist changed while loading")
	}
	callbacks := make(map[int64]func(), len(items))
	views := make(map[int64]func(), len(items))
	subtitles := make(map[int64]SubtitleResolver, len(items))
	subtitleSavers := make(map[int64]SubtitleOffsetSaver, len(items))
	subtitleSelectionSavers := make(map[int64]SubtitleSelectionSaver, len(items))
	rotations := make(map[int64]playlistRotation, len(items))
	editableSubtitles := make(map[string]bool, len(items))
	reporters := make(map[int64]func() *playback.Reporter, len(items))
	titles := make(map[string]string, len(items))
	points := make(map[string]*PlaylistHighlight)
	visuals := make(map[string]playlistVisual, len(items))
	sources := make(map[string]PlaylistCoverResolver)
	for index, entry := range entries {
		callbacks[entry.ID] = items[index].OnStarted
		if items[index].OnViewed != nil {
			views[entry.ID] = items[index].OnViewed
		}
		subtitles[entry.ID] = items[index].Options.ResolveSubtitle
		subtitleSavers[entry.ID] = items[index].Options.SaveSubtitleOffset
		subtitleSelectionSavers[entry.ID] = items[index].Options.SaveSubtitleSelection
		rotations[entry.ID] = playlistRotation{videoID: items[index].Options.VideoID, initial: normalizedRotation(items[index].Options.Rotation), save: items[index].Options.SaveRotation}
		editableSubtitles[strconv.FormatInt(entry.ID, 10)] = subtitleSavers[entry.ID] != nil
		reporters[entry.ID] = items[index].Options.NewWatchReporter
		if title := strings.TrimSpace(items[index].Title); title != "" {
			titles[strconv.FormatInt(entry.ID, 10)] = title
		}
		if items[index].Highlight != nil {
			points[strconv.FormatInt(entry.ID, 10)] = items[index].Highlight
		}
		item := items[index]
		key := playlistVisualKey(item)
		title := item.Title
		if item.Highlight != nil {
			title = item.Highlight.VideoTitle
		}
		if strings.TrimSpace(title) == "" {
			title = filepath.Base(item.Path)
		}
		visuals[strconv.FormatInt(entry.ID, 10)] = playlistVisual{Key: key, VideoID: item.Options.VideoID, Title: title}
		sources[key] = item.Cover
	}
	s.events.setCallbacks(callbacks)
	s.events.setViewCallbacks(views)
	s.events.setSubtitles(subtitles, subtitleSavers, subtitleSelectionSavers)
	s.events.setRotations(rotations)
	s.events.setWatchReporters(reporters)
	if err := client.run([]any{"set_property", "user-data/javboss/subtitle-editable-entries", editableSubtitles}); err != nil {
		return err
	}
	if err := client.run([]any{"set_property", "user-data/javboss/playlist-titles", titles}); err != nil {
		return err
	}
	covers := newPlaylistCovers(s.ipcPath, sources)
	s.events.setPlaylistCovers(covers)
	if err := client.run([]any{"set_property", "user-data/javboss/playlist-visuals", map[string]any{"generation": covers.generation, "entries": visuals}}); err != nil {
		s.events.setPlaylistCovers(nil)
		return err
	}
	if err := client.run([]any{"set_property", "user-data/javboss/playlist-highlights", points}); err != nil {
		return err
	}
	if mode.HighlightMode && len(points) > 0 {
		if err := client.run([]any{"script-message-to", "playlist_sidebar", "show"}); err != nil {
			return err
		}
	}
	if err := client.run([]any{"playlist-play-index", startIndex}); err != nil {
		return err
	}
	if !shouldRestoreWindowBeforeLoad() {
		time.Sleep(darwinAfterLoadWindowRestoreDelay)
	}
	for _, command := range buildAfterLoadCommands() {
		if err := client.run(command); err != nil {
			if isOptionalPlaybackCommand(command) {
				logging.Error("optional mpv ipc command ignored: %v", err)
				continue
			}
			return err
		}
	}
	return nil
}

func buildCommand(path string, options PlayOptions) (*exec.Cmd, error) {
	cmd, _, err := buildCommandWithIPC(path, options)
	return cmd, err
}

func buildOneShotCommand(path string, options PlayOptions) (*exec.Cmd, string, error) {
	ipcPath, err := playbackIPCPath()
	if err != nil {
		return nil, "", err
	}
	cmd, err := buildCommandArgs(path, options, ipcPath, false)
	return cmd, ipcPath, err
}

func buildCommandWithIPC(path string, options PlayOptions) (*exec.Cmd, string, error) {
	ipcPath, err := playbackIPCPath()
	if err != nil {
		return nil, "", err
	}
	cmd, err := buildCommandArgs(path, options, ipcPath, true)
	if err != nil {
		return nil, "", err
	}
	return cmd, ipcPath, nil
}

func buildCommandArgs(path string, options PlayOptions, ipcPath string, startIdle bool) (*exec.Cmd, error) {
	mpvPath, err := ResolvePath()
	if err != nil {
		return nil, err
	}
	inputConfPath, err := ensureInputConf()
	if err != nil {
		return nil, err
	}
	mpvConfigPath, err := ensureConfig()
	if err != nil {
		return nil, err
	}
	modernZ, err := ensureModernZAssets()
	if err != nil {
		return nil, err
	}
	args := make([]string, 0, 12)
	args = append(args, "--script="+modernZ.SubtitleScriptPath)
	args = append(args, "--config-dir="+modernZ.ConfigDir)
	if runtime.GOOS == "linux" && os.Getenv("JAVBOSS_BUILD_MODE") != "release" {
		args = append(args, "--vo=x11")
	}
	args = append(args, "--load-scripts=no")
	args = append(args, "--load-console=yes", "--load-select=yes", "--load-stats-overlay=yes")
	args = append(args, "--include="+mpvConfigPath)
	if ipcPath != "" {
		if startIdle {
			args = append(args, "--idle=yes")
			args = append(args, "--force-window=yes")
		}
		args = append(args, "--input-ipc-server="+ipcPath)
	}
	args = append(args, buildThumbfastScriptArgs(mpvPath, options.EnableNetworkThumbnail)...)
	args = append(args, "--script="+modernZ.ScriptPath)
	args = append(args, "--script="+modernZ.ThumbfastScriptPath)
	args = append(args, "--script="+modernZ.PlaylistScriptPath)
	args = append(args, "--script="+modernZ.ControlScriptPath)
	args = append(args, "--script="+modernZ.HighlightSidebarPath)
	if statePath := playlistSidebarStatePath(); statePath != "" {
		args = append(args, "--script-opt=playlist_sidebar-state_file="+statePath)
	}
	if runtime.GOOS == "darwin" {
		args = append(args, "--script="+modernZ.WindowGeometryScriptPath)
	}
	if screenshotArgs, err := buildPlaybackScreenshotArgs(options); err != nil {
		return nil, err
	} else if len(screenshotArgs) > 0 {
		args = append(args, screenshotArgs...)
	}
	if hotkeyHint, err := buildStartupHotkeyHint(); err != nil {
		return nil, err
	} else if hotkeyHint != "" {
		args = append(args, "--osd-playing-msg="+hotkeyHint)
	}
	args = append(args, buildPlaybackStartArgs(options)...)
	args = append(args, options.WindowArgs...)
	args = append(args, "--input-conf="+inputConfPath)
	if strings.TrimSpace(path) != "" {
		if title := strings.TrimSpace(options.Title); title != "" {
			args = append(args, "--force-media-title="+title)
		}
		if rotation := normalizedRotation(options.Rotation); rotation != 0 {
			args = append(args, "--video-rotate="+strconv.Itoa(rotation))
		}
		args = append(args, "--", path)
	}
	return exec.Command(mpvPath, args...), nil
}

func buildThumbfastScriptArgs(mpvPath string, enableNetworkThumbnail bool) []string {
	if strings.TrimSpace(mpvPath) == "" {
		return nil
	}
	args := []string{"--script-opt=thumbfast-mpv_path=" + mpvPath}
	if enableNetworkThumbnail {
		args = append(args, "--script-opt=thumbfast-network=yes")
	}
	return args
}

func buildPlaybackStartArgs(options PlayOptions) []string {
	if options.StartTimeSec <= 0 {
		return nil
	}
	return []string{"--start=" + strconv.FormatFloat(options.StartTimeSec, 'f', -1, 64)}
}

func playbackIPCPath() (string, error) {
	id := strconv.FormatInt(nextIPCSessionID.Add(1), 10)
	if runtime.GOOS == "windows" {
		return `\\.\pipe\javboss-mpv-` + strconv.Itoa(os.Getpid()) + "-" + id, nil
	}
	return sessionPath("mpv-ipc-" + id + ".sock")
}

func buildBeforeLoadCommands(options PlayOptions) ([][]any, error) {
	commands := make([][]any, 0, 5)
	if loadConfiguredPlayerResumePlayback() {
		commands = append(commands, []any{"write-watch-later-config"})
	}
	if shouldRestoreWindowBeforeLoad() {
		commands = append(commands, []any{"set_property", "window-minimized", false})
	}
	commands = append(commands,
		[]any{"set_property", "pause", false},
		[]any{"set_property", "screenshot-template", playbackScreenshotTemplate},
	)

	dir, err := ensurePlaybackScreenshotDir(options)
	if err != nil {
		return nil, err
	}
	if dir == "" {
		dir, err = ensureFallbackScreenshotDir()
		if err != nil {
			return nil, err
		}
	}
	if dir != "" {
		commands = append(commands, []any{"set_property", "screenshot-directory", dir})
	}
	return commands, nil
}

func buildAfterLoadCommands() [][]any {
	if shouldRestoreWindowBeforeLoad() {
		return nil
	}
	return [][]any{{"set_property", "window-minimized", false}}
}

func shouldRestoreWindowBeforeLoad() bool {
	return runtime.GOOS != "darwin"
}

func isOptionalBeforeLoadCommand(command []any) bool {
	return isOptionalPlaybackCommand(command)
}

func isOptionalPlaybackCommand(command []any) bool {
	if len(command) == 0 {
		return false
	}
	name, _ := command[0].(string)
	if name == "write-watch-later-config" {
		return true
	}
	if len(command) < 2 {
		return false
	}
	property, _ := command[1].(string)
	return name == "set_property" && property == "window-minimized"
}

func buildLoadFileCommand(path string, options PlayOptions) ([]any, error) {
	return buildPlaylistLoadFileCommand(PlaylistItem{Path: path, Title: options.Title, Options: options}, "replace")
}

func buildPlaylistLoadFileCommand(item PlaylistItem, mode string) ([]any, error) {
	options := map[string]string{
		"screenshot-template": playbackScreenshotTemplate,
		"sub-delay":           "0",
		"video-rotate":        rotationLoadOption(item.Options.Rotation),
	}
	if title := strings.TrimSpace(item.Title); title != "" {
		options["force-media-title"] = title
	}
	screenshotDir, err := ensurePlaybackScreenshotDir(item.Options)
	if err != nil {
		return nil, err
	}
	if screenshotDir == "" {
		screenshotDir, err = ensureFallbackScreenshotDir()
		if err != nil {
			return nil, err
		}
	}
	if screenshotDir != "" {
		options["screenshot-directory"] = screenshotDir
	}
	if item.Options.HighlightMode {
		options["resume-playback"] = "no"
	}
	if item.Options.StartTimeSec > 0 || item.Options.HighlightMode {
		options["start"] = strconv.FormatFloat(item.Options.StartTimeSec, 'f', -1, 64)
	}
	return []any{"loadfile", item.Path, mode, -1, options}, nil
}

func buildPlaybackScreenshotArgs(options PlayOptions) ([]string, error) {
	screenshotDir, err := ensurePlaybackScreenshotDir(options)
	if err != nil {
		return nil, err
	}
	if screenshotDir == "" {
		return nil, nil
	}
	return []string{
		"--screenshot-directory=" + screenshotDir,
		"--screenshot-template=" + playbackScreenshotTemplate,
	}, nil
}

func ensurePlaybackScreenshotDir(options PlayOptions) (string, error) {
	dataDir := strings.TrimSpace(options.DataDir)
	if dataDir == "" || options.VideoID <= 0 {
		return "", nil
	}

	dir := filepath.Join(dataDir, "video", strconv.FormatInt(options.VideoID, 10), "screenshot")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("create mpv screenshot directory: %w", err)
	}
	return dir, nil
}

func ensureFallbackScreenshotDir() (string, error) {
	dir, err := sessionPath("screenshot")
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("create fallback mpv screenshot directory: %w", err)
	}
	return dir, nil
}

func waitForIPCReady(ipcPath string) error {
	deadline := time.Now().Add(ipcReadyTimeout)
	var lastErr error
	for time.Now().Before(deadline) {
		if err := runIPCCommand(ipcPath, []any{"get_property", "pid"}); err == nil {
			return nil
		} else {
			lastErr = err
		}
		time.Sleep(50 * time.Millisecond)
	}
	if lastErr != nil {
		return fmt.Errorf("wait for mpv ipc: %w", lastErr)
	}
	return errors.New("wait for mpv ipc timed out")
}

func runIPCCommand(ipcPath string, command []any) error {
	_, err := queryIPCCommand(ipcPath, command)
	return err
}

func queryIPCCommand(ipcPath string, command []any) (json.RawMessage, error) {
	client, err := dialIPCClient(ipcPath)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	return client.query(command)
}

// ipcClient sends commands over one connection. Opening a connection per
// command makes mpv start a client handler each time, which dominates the cost
// of loading long playlists.
type ipcClient struct {
	conn   io.ReadWriteCloser
	reader *bufio.Reader
}

func dialIPCClient(ipcPath string) (*ipcClient, error) {
	conn, err := dialMPVIPC(ipcPath, ipcCommandTimeout)
	if err != nil {
		return nil, err
	}
	return &ipcClient{conn: conn, reader: bufio.NewReader(conn)}, nil
}

// dialQuietIPCClient opens a connection that receives no mpv events, so a
// long command sequence cannot fill the pipe with unread event lines.
func dialQuietIPCClient(ipcPath string) (*ipcClient, error) {
	client, err := dialIPCClient(ipcPath)
	if err != nil {
		return nil, err
	}
	if err := client.run([]any{"disable_event", "all"}); err != nil {
		client.Close()
		return nil, err
	}
	return client, nil
}

func (c *ipcClient) Close() error {
	return c.conn.Close()
}

func (c *ipcClient) run(command []any) error {
	_, err := c.query(command)
	return err
}

func (c *ipcClient) query(command []any) (json.RawMessage, error) {
	if deadlineConn, ok := c.conn.(interface{ SetDeadline(time.Time) error }); ok {
		_ = deadlineConn.SetDeadline(time.Now().Add(ipcCommandTimeout))
	}

	requestID := nextIPCRequestID.Add(1)
	raw, err := json.Marshal(ipcRequest{
		Command:   command,
		RequestID: requestID,
	})
	if err != nil {
		return nil, err
	}
	raw = append(raw, '\n')
	if _, err := c.conn.Write(raw); err != nil {
		return nil, err
	}

	for {
		line, err := c.reader.ReadBytes('\n')
		if err != nil {
			return nil, err
		}

		var response ipcResponse
		if err := json.Unmarshal(line, &response); err != nil {
			continue
		}
		if response.RequestID != requestID {
			continue
		}
		if response.Error != "" && response.Error != "success" {
			return nil, &ipcResponseError{
				command: commandName(command),
				message: response.Error,
			}
		}
		return response.Data, nil
	}
}
func commandName(command []any) string {
	if len(command) == 0 {
		return ""
	}
	name, _ := command[0].(string)
	return name
}

func isIPCResponseError(err error) bool {
	var responseErr *ipcResponseError
	return errors.As(err, &responseErr)
}

func dialMPVIPC(path string, timeout time.Duration) (io.ReadWriteCloser, error) {
	if dialMPVIPCOverride != nil {
		return dialMPVIPCOverride(path, timeout)
	}
	return dialPlatformMPVIPC(path, timeout)
}

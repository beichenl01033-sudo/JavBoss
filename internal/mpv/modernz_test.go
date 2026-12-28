package mpv

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEnsureModernZAssetsCopiesScriptOptionsAndFont(t *testing.T) {
	files := map[string]string{
		"modernz.lua":                   "-- test lua\n",
		"modernz.conf":                  "layout=modern\n",
		"modernz-icons.ttf":             "test font",
		"thumbfast.lua":                 "-- thumbfast lua\n",
		"thumbfast.conf":                "max_height=200\n",
		"playlist_sidebar.lua":          "-- playlist sidebar lua\n",
		"playlist_sidebar.conf":         "width=280\n",
		"javboss_control.lua":           "-- javboss control lua\n",
		"javboss_highlight_sidebar.lua": "-- javboss highlight sidebar lua\n",
		"window_geometry.lua":           "-- window geometry lua\n",
		"subtitles.lua":                 "-- subtitles lua\n",
		"subtitle_offset_input.lua":     "-- subtitle offset input lua\n",
	}
	sourceDir := writeModernZTestAssets(t)

	t.Setenv(modernZEnvDir, sourceDir)

	assets, err := ensureModernZAssets()
	if err != nil {
		t.Fatalf("ensureModernZAssets returned error: %v", err)
	}

	expected := map[string]string{
		filepath.Join(assets.ConfigDir, "scripts", "modernz.lua"):                   files["modernz.lua"],
		filepath.Join(assets.ConfigDir, "script-opts", "modernz.conf"):              files["modernz.conf"],
		filepath.Join(assets.ConfigDir, "fonts", "modernz-icons.ttf"):               files["modernz-icons.ttf"],
		filepath.Join(assets.ConfigDir, "scripts", "thumbfast.lua"):                 files["thumbfast.lua"],
		filepath.Join(assets.ConfigDir, "script-opts", "thumbfast.conf"):            files["thumbfast.conf"],
		filepath.Join(assets.ConfigDir, "scripts", "playlist_sidebar.lua"):          files["playlist_sidebar.lua"],
		filepath.Join(assets.ConfigDir, "script-opts", "playlist_sidebar.conf"):     files["playlist_sidebar.conf"],
		filepath.Join(assets.ConfigDir, "scripts", "javboss_control.lua"):           files["javboss_control.lua"],
		filepath.Join(assets.ConfigDir, "scripts", "javboss_highlight_sidebar.lua"): files["javboss_highlight_sidebar.lua"],
		assets.SubtitleScriptPath: files["subtitles.lua"],
		filepath.Join(assets.ConfigDir, "scripts", "subtitle_offset_input.lua"): files["subtitle_offset_input.lua"],
		assets.ScriptPath:               files["modernz.lua"],
		assets.ThumbfastScriptPath:      files["thumbfast.lua"],
		assets.PlaylistScriptPath:       files["playlist_sidebar.lua"],
		assets.ControlScriptPath:        files["javboss_control.lua"],
		assets.HighlightSidebarPath:     files["javboss_highlight_sidebar.lua"],
		assets.WindowGeometryScriptPath: files["window_geometry.lua"],
	}
	for path, content := range expected {
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read copied asset %s: %v", path, err)
		}
		if string(got) != content {
			t.Fatalf("expected copied asset %s to contain %q, got %q", path, content, string(got))
		}
	}
}

func TestBundledModernZEnablesFullscreenAutohide(t *testing.T) {
	sourceDir, err := findModernZSourceDir()
	if err != nil {
		t.Fatalf("find ModernZ source dir: %v", err)
	}

	config, err := os.ReadFile(filepath.Join(sourceDir, "modernz.conf"))
	if err != nil {
		t.Fatalf("read ModernZ config: %v", err)
	}
	if !strings.Contains(string(config), "fullscreen_autohide=yes\n") {
		t.Fatalf("expected bundled ModernZ config to enable fullscreen autohide")
	}
	if !strings.Contains(string(config), "osc_height=52\n") {
		t.Fatalf("expected bundled ModernZ config to use compact OSC height")
	}
	for _, expected := range []string{
		"playpause_size=22\n",
		"midbuttons_size=19\n",
		"sidebuttons_size=19\n",
		"highlight_button=yes\n",
		"clip_button=yes\n",
		"playlist_mbtn_left_command=script-message-to playlist_sidebar toggle\n",
		"highlight_mbtn_left_command=script-message-to javboss_highlight_sidebar toggle\n",
		"audio_tracks_button=no\n",
		"subtitles_button=yes\n",
		"speed_button=no\n",
		"ontop_button=no\n",
		"info_button=no\n",
		"fullscreen_button=no\n",
		"menu_button=yes\n",
		"menu_mbtn_left_command=script-message-to javboss_control more-menu\n",
		"layout=modern\n",
		"show_title=yes\n",
		"osc_color=#0F1013\n",
		"seekbarfg_color=#FF5C7A\n",
		"osc_fade_strength=80\n",
		"fade_blur_strength=55\n",
		"dynamic_margins=yes\n",
		"persistent_progress=yes\n",
		"visibility=auto\n",
	} {
		if !strings.Contains(string(config), expected) {
			t.Fatalf("expected bundled ModernZ config to contain %q", expected)
		}
	}

	script, err := os.ReadFile(filepath.Join(sourceDir, "modernz.lua"))
	if err != nil {
		t.Fatalf("read ModernZ script: %v", err)
	}
	for _, expected := range []string{
		`visibility_mode("auto", true)`,
		`mp.set_property_number("video-margin-ratio-bottom", 0)`,
		`user_opts.deadzonesize = 0`,
		`user_opts.keep_with_cursor = false`,
		`visibility_mode(restore_visibility, true)`,
	} {
		if !strings.Contains(string(script), expected) {
			t.Fatalf("expected bundled ModernZ script to contain %q", expected)
		}
	}
}

func TestBundledPlaylistSidebarIsPersistentAndInteractive(t *testing.T) {
	sourceDir, err := findModernZSourceDir()
	if err != nil {
		t.Fatalf("find ModernZ source dir: %v", err)
	}

	config, err := os.ReadFile(filepath.Join(sourceDir, "playlist_sidebar.conf"))
	if err != nil {
		t.Fatalf("read playlist sidebar config: %v", err)
	}
	for _, expected := range []string{
		"enabled=yes\n",
		"width=320\n",
		"min_width=240\n",
		"resize_handle_width=10\n",
		"control_bar_height=96\n",
		"font_size=18\n",
		"font=auto\n",
		"auto_hide_single=yes\n",
		"hide_fullscreen=yes\n",
		"scroll_rows=1\n",
		"smooth_scroll=yes\n",
	} {
		if !strings.Contains(string(config), expected) {
			t.Fatalf("expected bundled playlist sidebar config to contain %q", expected)
		}
	}

	script, err := os.ReadFile(filepath.Join(sourceDir, "playlist_sidebar.lua"))
	if err != nil {
		t.Fatalf("read playlist sidebar script: %v", err)
	}
	for _, expected := range []string{
		`mp.create_osd_overlay("ass-events")`,
		`local left = math.max(0, pane_left - math.floor(opts.resize_handle_width / 2))`,
		`mp.commandv("playlist-play-index", index - 1)`,
		`publish_width(reserved_width * scale_x)`,
		`pin_controls(true)`,
		`value and "always" or "auto"`,
		`{"mbtn_left", end_click, begin_click}`,
		`if mouse_x and math.abs(mouse_x - pane_left) <= opts.resize_handle_width then`,
		`{"mouse_move", handle_mouse_move}`,
		`local handle_active = dragging or handle_hovered`,
		`return "Microsoft YaHei UI"`,
		`return "PingFang SC"`,
		`return "Noto Sans CJK SC"`,
		`\\fn%s`,
		`update_interaction_area(width, panel_bottom, interaction_expanded())`,
		`mp.register_script_message("locate", reveal_and_locate)`,
		`local changed = hovered ~= handle_hovered`,
		`if not mouse_x or mouse_x < pane_left then`,
		`}↔`,
		`current_width = next_width`,
		`table.concat(parts, "\n")`,
		`{"wheel_up", function() scroll(-1) end}`,
		`{"wheel_down", function() scroll(1) end}`,
		`mp.get_property_native("options/save-position-on-quit", false)`,
		`mp.get_property_native("eof-reached", false)`,
		`mp.commandv("write-watch-later-config")`,
		`mp.add_hook("on_unload", 50, save_position_before_unload)`,
		`mp.register_script_message("toggle", toggle_sidebar)`,
		`sidebar_collapsed = true`,
		`右上角 × 或列表按钮收起`,
	} {
		if !strings.Contains(string(script), expected) {
			t.Fatalf("expected bundled playlist sidebar script to contain %q", expected)
		}
	}
	if !strings.Contains(string(script), `set_video_margin(opts.dock_sidebar and reserved_width/width or 0)`) {
		t.Fatal("docked sidebar must reserve video space with an explicit overlay fallback")
	}
	dragCheck := strings.Index(string(script), `if mouse_x and math.abs(mouse_x - pane_left) <= opts.resize_handle_width then`)
	videoAreaCheck := strings.Index(string(script), `if not mouse_x or mouse_x < pane_left then`)
	if dragCheck < 0 || videoAreaCheck < 0 || dragCheck >= videoAreaCheck {
		t.Fatal("expected resize handle detection before the video-area click guard")
	}

	modernZScript, err := os.ReadFile(filepath.Join(sourceDir, "modernz.lua"))
	if err != nil {
		t.Fatalf("read ModernZ script: %v", err)
	}
	for _, expected := range []string{
		`displayresx = 0`,
		`osc_param.playresx = control_canvas_width(osc_param.displayresx)`,
		`set_osd(state.osd, osc_param.displayresx, osc_param.playresy, ass.text, 1000)`,
	} {
		if !strings.Contains(string(modernZScript), expected) {
			t.Fatalf("expected ModernZ sidebar integration to contain %q", expected)
		}
	}
}

func TestBundledJavBossControlSupportsHighlightsAndBackgroundClips(t *testing.T) {
	sourceDir, err := findModernZSourceDir()
	if err != nil {
		t.Fatalf("find ModernZ source dir: %v", err)
	}

	control, err := os.ReadFile(filepath.Join(sourceDir, "javboss_control.lua"))
	if err != nil {
		t.Fatalf("read JavBoss control script: %v", err)
	}
	for _, expected := range []string{
		`mp.register_script_message("add-highlight", add_highlight)`,
		`mp.register_script_message("manage-highlights", manage_highlights)`,
		`mp.register_script_message("clip-click", clip_click)`,
		`utils.join_path(video_dir, "highlights.json")`,
		`mp.set_property("user-data/javboss/clip-request", payload)`,
		`start_seconds = clip_a`,
		`end_seconds = clip_b`,
		`剪辑任务已提交到 JavBoss，可关闭播放器`,
		`mp.register_script_message("more-menu", more_menu)`,
		`prompt = "更多"`,
		`prompt = "播放速度"`,
		`prompt = "确认删除 "`,
	} {
		if !strings.Contains(string(control), expected) {
			t.Fatalf("expected JavBoss control script to contain %q", expected)
		}
	}
	modernZ, err := os.ReadFile(filepath.Join(sourceDir, "modernz.lua"))
	if err != nil {
		t.Fatalf("read ModernZ script: %v", err)
	}
	for _, expected := range []string{
		`highlight_mbtn_left_command = "script-message-to javboss_highlight_sidebar toggle"`,
		`clip_mbtn_left_command = "script-message-to javboss_control clip-click"`,
		`new_element("highlight", "button")`,
		`new_element("clip", "button")`,
		`new_element("menu", "button")`,
		`local navigation_visible = pl_count > 1`,
		`elements["playlist_prev"].enabled = pl_pos > 1`,
		`elements["playlist_next"].enabled = pl_pos < pl_count`,
	} {
		if !strings.Contains(string(modernZ), expected) {
			t.Fatalf("expected ModernZ script to contain %q", expected)
		}
	}

	highlightSidebar, err := os.ReadFile(filepath.Join(sourceDir, "javboss_highlight_sidebar.lua"))
	if err != nil {
		t.Fatalf("read JavBoss highlight sidebar: %v", err)
	}
	for _, expected := range []string{
		`control_bar_height = 96`,
		`mp.register_script_message("toggle", toggle_sidebar)`,
		`mp.commandv("script-message-to", "javboss_control", "add-highlight")`,
		`mp.commandv("script-message-to", "javboss_control", "confirm-delete-highlight", tostring(index))`,
		`mp.commandv("script-message-to", "javboss_control", "rename-highlight", tostring(index))`,
		`点击跳转 · 右键重命名 · × 删除`,
		`math.floor(panel_bottom * scale_y + 0.5)`,
		`pin_controls(true)`,
	} {
		if !strings.Contains(string(highlightSidebar), expected) {
			t.Fatalf("expected highlight sidebar to contain %q", expected)
		}
	}
	if strings.Contains(string(highlightSidebar), `video-margin-ratio-right`) {
		t.Fatal("highlight sidebar must overlay the video without changing its right margin")
	}
}

func TestSessionPathsSharePerProcessRoot(t *testing.T) {
	sourceDir := writeModernZTestAssets(t)
	t.Setenv(modernZEnvDir, sourceDir)

	inputPath, err := ensureInputConf()
	if err != nil {
		t.Fatalf("ensureInputConf returned error: %v", err)
	}
	configPath, err := ensureConfig()
	if err != nil {
		t.Fatalf("ensureConfig returned error: %v", err)
	}
	modernZ, err := ensureModernZAssets()
	if err != nil {
		t.Fatalf("ensureModernZAssets returned error: %v", err)
	}

	root, err := sessionDir()
	if err != nil {
		t.Fatalf("sessionDir returned error: %v", err)
	}
	expected := []string{inputPath, configPath, modernZ.ConfigDir, modernZ.ScriptPath, modernZ.ThumbfastScriptPath, modernZ.PlaylistScriptPath, modernZ.ControlScriptPath, modernZ.HighlightSidebarPath, modernZ.WindowGeometryScriptPath, modernZ.SubtitleScriptPath}
	for _, path := range expected {
		if !strings.HasPrefix(path, root+string(os.PathSeparator)) {
			t.Fatalf("expected %s to be under isolated mpv session dir %s", path, root)
		}
	}
}

func writeModernZTestAssets(t *testing.T) string {
	t.Helper()

	sourceDir := t.TempDir()
	files := map[string]string{
		"modernz.lua":                   "-- test lua\n",
		"modernz.conf":                  "layout=modern\n",
		"modernz-icons.ttf":             "test font",
		"thumbfast.lua":                 "-- thumbfast lua\n",
		"thumbfast.conf":                "max_height=200\n",
		"playlist_sidebar.lua":          "-- playlist sidebar lua\n",
		"playlist_sidebar.conf":         "width=280\n",
		"javboss_control.lua":           "-- javboss control lua\n",
		"javboss_highlight_sidebar.lua": "-- javboss highlight sidebar lua\n",
		"window_geometry.lua":           "-- window geometry lua\n",
		"subtitles.lua":                 "-- subtitles lua\n",
		"subtitle_offset_input.lua":     "-- subtitle offset input lua\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(sourceDir, name), []byte(content), 0o644); err != nil {
			t.Fatalf("write source asset: %v", err)
		}
	}
	return sourceDir
}

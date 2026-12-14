package migrations

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddNamedMigrationContext("202612140001_add_player_hotkey_defaults.go", addPlayerHotkeyDefaults, irreversibleMigration)
}

// Hotkeys introduced together with playlist and highlight controls. A saved
// custom list replaces every default, so these are merged into it once;
// entries the user removes afterwards stay removed.
var addedPlayerHotkeyDefaults = []map[string]any{
	{"key": "PageUp", "action": "playlist_prev", "amount": 0},
	{"key": "PageDown", "action": "playlist_next", "amount": 0},
	{"key": "Enter", "action": "fullscreen", "amount": 0},
	{"key": "m", "action": "mute", "amount": 0},
	{"key": "l", "action": "toggle_playlist", "amount": 0},
	{"key": "h", "action": "add_highlight", "amount": 0},
	{"key": "j", "action": "toggle_highlights", "amount": 0},
	{"key": "WheelUp", "action": "volume", "amount": 5},
	{"key": "WheelDown", "action": "volume", "amount": -5},
}

func normalizedPlayerHotkeyKey(raw any) string {
	key, _ := raw.(string)
	key = strings.TrimSpace(key)
	if len([]rune(key)) == 1 {
		return strings.ToLower(key)
	}
	return key
}

func addPlayerHotkeyDefaults(ctx context.Context, tx *sql.Tx) error {
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT value FROM config WHERE key = 'player_hotkeys'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && strings.TrimSpace(raw) == "") {
		return nil // No custom list: the built-in defaults already include these keys.
	}
	if err != nil {
		return err
	}
	var hotkeys []map[string]any
	if json.Unmarshal([]byte(raw), &hotkeys) != nil || len(hotkeys) == 0 {
		return nil // The players fall back to defaults for unreadable or empty lists.
	}
	keys := make(map[string]bool, len(hotkeys))
	actions := make(map[string]bool, len(hotkeys))
	for _, item := range hotkeys {
		keys[normalizedPlayerHotkeyKey(item["key"])] = true
		if action, ok := item["action"].(string); ok {
			actions[strings.ToLower(strings.TrimSpace(action))] = true
		}
	}
	added := false
	for _, item := range addedPlayerHotkeyDefaults {
		key, action := item["key"].(string), item["action"].(string)
		// Volume already exists on other keys; only the new wheel bindings are added.
		if keys[normalizedPlayerHotkeyKey(key)] || (action != "volume" && actions[action]) || len(hotkeys) >= 100 {
			continue
		}
		hotkeys = append(hotkeys, item)
		keys[normalizedPlayerHotkeyKey(key)] = true
		added = true
	}
	if !added {
		return nil
	}
	encoded, err := json.Marshal(hotkeys)
	if err != nil {
		return err
	}
	return execDB(ctx, tx, `UPDATE config SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = 'player_hotkeys'`, string(encoded))
}

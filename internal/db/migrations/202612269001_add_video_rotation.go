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
	goose.AddNamedMigrationContext("202612269001_add_video_rotation.go", addVideoRotation, irreversibleMigration)
}

// A saved custom hotkey list replaces every default, so the rotate binding is
// merged into it once unless the key or the action is already taken.
var addedRotateHotkey = map[string]any{"key": "r", "action": "rotate", "amount": 0}

func addVideoRotation(ctx context.Context, tx *sql.Tx) error {
	if err := addColumnIfMissing(ctx, tx, "video", "rotation", "integer NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	var raw string
	err := tx.QueryRowContext(ctx, `SELECT value FROM config WHERE key = 'player_hotkeys'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && strings.TrimSpace(raw) == "") {
		return nil
	}
	if err != nil {
		return err
	}
	var hotkeys []map[string]any
	if json.Unmarshal([]byte(raw), &hotkeys) != nil || len(hotkeys) == 0 || len(hotkeys) >= 100 {
		return nil
	}
	for _, item := range hotkeys {
		action, _ := item["action"].(string)
		if normalizedPlayerHotkeyKey(item["key"]) == "r" || strings.EqualFold(strings.TrimSpace(action), "rotate") {
			return nil
		}
	}
	encoded, err := json.Marshal(append(hotkeys, addedRotateHotkey))
	if err != nil {
		return err
	}
	return execDB(ctx, tx, `UPDATE config SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = 'player_hotkeys'`, string(encoded))
}

package migrations

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddNamedMigrationContext("202612210001_normalize_video_location_modified_at_utc.go", normalizeVideoLocationModifiedAtUTC, irreversibleMigration)
}

// sqliteTimeLayout matches how go-sqlite3 writes time.Time values, which is
// also how directory scans store file modification times.
const sqliteTimeLayout = "2006-01-02 15:04:05.999999999-07:00"

// normalizeVideoLocationModifiedAtUTC rewrites file modification times that a
// rename stored with a local UTC offset. SQLite compares these TEXT values
// lexically, so a +08:00 value sorted eight hours newer than the same instant
// written as +00:00. Only the representation changes, never the instant.
func normalizeVideoLocationModifiedAtUTC(ctx context.Context, tx *sql.Tx) error {
	// CAST keeps go-sqlite3 from converting the DATETIME column to time.Time and
	// back to RFC 3339, so the stored text is what gets parsed.
	rows, err := tx.QueryContext(ctx, `SELECT id, CAST(modified_at AS TEXT) FROM video_location
		WHERE typeof(modified_at) = 'text' AND modified_at NOT LIKE '%+00:00'`)
	if err != nil {
		return fmt.Errorf("load non-UTC video location times: %w", err)
	}
	type update struct {
		id    int64
		value string
	}
	var updates []update
	for rows.Next() {
		var (
			id  int64
			raw string
		)
		if err := rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return fmt.Errorf("scan video location time: %w", err)
		}
		parsed, err := time.Parse(sqliteTimeLayout, raw)
		if err != nil {
			// Leave values in an unknown format untouched rather than guess.
			continue
		}
		updates = append(updates, update{id: id, value: parsed.UTC().Format(sqliteTimeLayout)})
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, item := range updates {
		if err := execDB(ctx, tx, `UPDATE video_location SET modified_at = ? WHERE id = ?`, item.value, item.id); err != nil {
			return fmt.Errorf("normalize video location %d time: %w", item.id, err)
		}
	}
	return nil
}

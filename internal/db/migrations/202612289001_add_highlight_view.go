package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddNamedMigrationContext("202612289001_add_highlight_view.go", addHighlightView, irreversibleMigration)
}

// Views start from this release; earlier highlight playback was not recorded.
func addHighlightView(ctx context.Context, tx *sql.Tx) error {
	return execStatements(ctx, tx,
		`CREATE TABLE highlight_view (
			id integer PRIMARY KEY AUTOINCREMENT,
			video_id integer NOT NULL,
			highlight_time real NOT NULL,
			mode text NOT NULL,
			viewed_at datetime NOT NULL,
			CONSTRAINT fk_highlight_view_video FOREIGN KEY (video_id) REFERENCES video(id) ON DELETE CASCADE ON UPDATE CASCADE
		)`,
		"CREATE INDEX idx_highlight_view_video_time ON highlight_view(video_id, highlight_time)",
		"CREATE INDEX idx_highlight_view_viewed_at ON highlight_view(viewed_at)",
	)
}

package store

import (
	"database/sql"
	"fmt"
	"strconv"
	"time"
)

// OpenReadOnly opens an existing database file for reading only, without
// taking the instance lock, creating the file, migrating it or changing it in
// any way. It is for diagnostics that must work while "ledger serve" runs (for
// example "ledger config check" showing the stored settings layer). The
// connection can read what a running server has committed; it cannot write.
// The caller closes it. A missing file is an error.
func OpenReadOnly(path string, busy time.Duration) (*sql.DB, error) {
	if err := checkPath(path); err != nil {
		return nil, err
	}
	db, err := sql.Open(driverName, "file:"+escapeURIPath(path)+"?mode=ro&_busy_timeout="+strconv.FormatInt(busy.Milliseconds(), 10))
	if err != nil {
		return nil, fmt.Errorf("store: %w", err)
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

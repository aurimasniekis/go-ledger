package logging

import (
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// NewULID returns a new ULID: 48 bits of millisecond time then 80 bits of
// entropy, as 26 Crockford base32 characters. It sorts by creation time to the
// millisecond. Request and job IDs use the same encoding as resource
// identifiers (resource.NewID). IDs within one millisecond are monotonic
// (the previous one plus 1), so they are predictable from a neighbour and
// must never be used as secrets.
func NewULID() string { return resource.NewID() }

func ulidAt(t time.Time) string { return resource.NewIDAt(t) }

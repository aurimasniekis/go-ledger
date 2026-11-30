package occurrences

import "github.com/aurimasniekis/go-ledger/internal/domain/occurrences"

// ListQuery exposes the list SELECT so a test can ask SQLite for its plan.
func ListQuery(f occurrences.ListFilter, afterDue string) (string, []any) {
	return listQuery(f, afterDue)
}

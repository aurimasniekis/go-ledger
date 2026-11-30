package main

import (
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// TestCLIOccurrencesDueRange drives occurrences list --due-from/--due-to
// through the real handlers: a range across a month boundary, the text and
// JSON forms, and the refusals the server gives for bad combinations.
func TestCLIOccurrencesDueRange(t *testing.T) {
	c := newCLIFixture(t)
	c.api.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	c.api.createCommitment(t, strings.Replace(monthEndBody, `"day":31`, `"day":5`, 1))
	c.api.createCommitment(t, strings.Replace(monthEndBody, `"day":31`, `"day":25`, 1))

	var p ledgerclient.Page[ledgerclient.ListedOccurrence]
	c.json(adminToken, &p, "occurrences", "list", "--due-from", "2026-11-21", "--due-to", "2026-12-10")
	if len(p.Items) != 2 || p.Items[0].DueDate != "2026-11-25" || p.Items[1].DueDate != "2026-12-05" || p.Items[0].CommitmentName != "VPS" {
		t.Fatalf("range across a month boundary: %+v", p)
	}
	c.json(adminToken, &p, "occurrences", "list", "--due-from", "2026-11-25", "--due-to", "2026-11-25")
	if len(p.Items) != 1 || p.Items[0].DueDate != "2026-11-25" {
		t.Fatalf("inclusive bounds: %+v", p)
	}
	c.json(adminToken, &p, "occurrences", "list", "--due-from", "2026-11-01", "--due-to", "2027-01-31", "--all", "--limit", "2")
	if len(p.Items) != 6 {
		t.Fatalf("--all over the range: %d items", len(p.Items))
	}
	rc, out, errb := c.run(adminToken, "occurrences", "list", "--due-from", "2026-11-21", "--due-to", "2026-12-10")
	if rc != 0 || !strings.Contains(out, "2026-11-25") || !strings.Contains(out, "2026-12-05") {
		t.Fatalf("text: %d %s %s", rc, out, errb)
	}

	c.fail(adminToken, 1, "due_date[gte]", "occurrences", "list", "--due-from", "2026-11-21")
	c.fail(adminToken, 1, "due_date[gte]", "occurrences", "list", "--due-to", "2026-11-21")
	c.fail(adminToken, 1, "month", "occurrences", "list", "--month", "2026-11", "--due-from", "2026-11-01", "--due-to", "2026-11-30")
	c.fail(adminToken, 1, "due_date[lte]", "occurrences", "list", "--due-from", "2026-11-30", "--due-to", "2026-11-01")
	c.fail(adminToken, 1, "at most 366 days", "occurrences", "list", "--due-from", "2026-01-01", "--due-to", "2027-01-02")
	c.fail(adminToken, 1, "due_date[gte]", "occurrences", "list", "--due-from", "nope", "--due-to", "2026-11-01")
}

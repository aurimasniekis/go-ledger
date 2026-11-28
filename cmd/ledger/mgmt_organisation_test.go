package main

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"testing"
)

// TestCLIOrganisation drives the organisation commands (O4, ADR-0053) against
// the real API: definitions with versions and the archive-first lifecycle,
// delete with --reassign-to, bucket members, assignments and their grants.
func TestCLIOrganisation(t *testing.T) {
	c := newCLIFixture(t)
	type def struct {
		ID       string  `json:"id"`
		Name     string  `json:"name"`
		ParentID *string `json:"parent_id"`
		Archived bool    `json:"archived"`
		Version  int64   `json:"version"`
	}
	var cm idVersion
	c.json(adminToken, &cm, "commitments", "create", "--name", "Rent", "--kind", "subscription", "--amount", "900.00", "--currency", "EUR",
		"--frequency", "monthly", "--day", "1", "--start-date", "2026-01-01")

	var home, rent, leisure def
	c.json(adminToken, &home, "categories", "create", "--name", "Home")
	c.json(adminToken, &rent, "categories", "create", "--name", "Rent", "--parent-id", home.ID)
	c.json(adminToken, &leisure, "categories", "create", "--name", "Leisure")
	if rent.ParentID == nil || *rent.ParentID != home.ID || home.Version != 1 {
		t.Fatalf("categories: %+v %+v", home, rent)
	}
	c.fail(adminToken, 2, "--name is required", "categories", "create")
	c.fail(adminToken, 1, "duplicate_name", "categories", "create", "--name", "home")

	// rename with an implicit version (reported) and a stale one.
	var renamed def
	c.json(adminToken, &renamed, "categories", "rename", home.ID, "--name", "Household")
	if renamed.Name != "Household" || renamed.Version != 2 {
		t.Fatalf("rename: %+v", renamed)
	}
	c.fail(adminToken, 1, "conflict", "categories", "rename", home.ID, "--name", "x", "--version", "1")

	// move: to top level, back under a parent; exactly one of the two flags.
	var moved def
	c.json(adminToken, &moved, "categories", "move", rent.ID, "--top-level")
	if moved.ParentID != nil {
		t.Fatalf("move to top level: %+v", moved)
	}
	c.json(adminToken, &moved, "categories", "move", rent.ID, "--parent", home.ID)
	if moved.ParentID == nil || *moved.ParentID != home.ID {
		t.Fatalf("move under: %+v", moved)
	}
	c.fail(adminToken, 2, "exactly one of", "categories", "move", rent.ID)
	c.fail(adminToken, 2, "exactly one of", "categories", "move", rent.ID, "--parent", home.ID, "--top-level")

	// list: text, filters and JSON.
	if rc, out, _ := c.run(adminToken, "categories", "list"); rc != 0 || !strings.Contains(out, "Household") || !strings.Contains(out, "Leisure") {
		t.Fatalf("list: %d %s", rc, out)
	}
	var page struct {
		Items []def `json:"items"`
	}
	c.json(adminToken, &page, "categories", "list", "--parent-id", "none", "--all")
	if len(page.Items) != 2 {
		t.Fatalf("top-level categories: %+v", page.Items)
	}
	c.fail(adminToken, 2, "--archived must be", "labels", "list", "--archived", "maybe")
	c.fail(adminToken, 2, "flag provided but not defined", "labels", "list", "--parent-id", "none")

	// labels and buckets, archive and unarchive.
	var fixed, shared, bucket def
	c.json(adminToken, &fixed, "labels", "create", "--name", "Fixed")
	c.json(adminToken, &shared, "labels", "create", "--name", "Shared")
	c.json(adminToken, &bucket, "buckets", "create", "--name", "Joint")
	var arch def
	c.json(adminToken, &arch, "labels", "archive", shared.ID)
	if !arch.Archived {
		t.Fatalf("archive: %+v", arch)
	}
	c.json(adminToken, &page, "labels", "list", "--archived", "false")
	if len(page.Items) != 1 || page.Items[0].ID != fixed.ID {
		t.Fatalf("active labels: %+v", page.Items)
	}
	c.json(adminToken, &arch, "labels", "unarchive", shared.ID)
	if arch.Archived {
		t.Fatalf("unarchive: %+v", arch)
	}

	// bucket members.
	if rc, out, errb := c.run(adminToken, "buckets", "add-member", bucket.ID, "--type", "commitment", "--object", cm.ID); rc != 0 || !strings.Contains(out, "added commitment") {
		t.Fatalf("add-member: %d %s %s", rc, out, errb)
	}
	if rc, _, _ := c.run(adminToken, "buckets", "add-member", bucket.ID, "--type", "commitment", "--object", cm.ID); rc != 0 {
		t.Fatalf("add-member is idempotent: %d", rc)
	}
	var members struct {
		Items []struct {
			ObjectType string `json:"object_type"`
			ObjectID   string `json:"object_id"`
		} `json:"items"`
	}
	c.json(adminToken, &members, "buckets", "members", bucket.ID)
	if len(members.Items) != 1 || members.Items[0].ObjectID != cm.ID {
		t.Fatalf("members: %+v", members)
	}
	if rc, out, _ := c.run(adminToken, "buckets", "members", bucket.ID); rc != 0 || !strings.Contains(out, cm.ID) {
		t.Fatalf("members text: %d %s", rc, out)
	}
	c.fail(adminToken, 2, "--type must be", "buckets", "add-member", bucket.ID, "--type", "transaction", "--object", cm.ID)
	c.fail(adminToken, 2, "--object is required", "buckets", "remove-member", bucket.ID, "--type", "account")

	// assignments.
	var a struct {
		ObjectType string `json:"object_type"`
		Category   *struct {
			Category *def   `json:"category"`
			Origin   string `json:"origin"`
		} `json:"category"`
		Labels []struct {
			Label def `json:"label"`
		} `json:"labels"`
		RemovedLabels []struct {
			Label def `json:"label"`
		} `json:"removed_labels"`
		Buckets []def `json:"buckets"`
	}
	c.json(adminToken, &a, "organisation", "get", "commitment", cm.ID)
	if a.Category != nil || len(a.Buckets) != 1 || a.Buckets[0].ID != bucket.ID {
		t.Fatalf("get: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "set-category", "commitment", cm.ID, "--category", rent.ID)
	if a.Category == nil || a.Category.Category == nil || a.Category.Category.ID != rent.ID || a.Category.Origin != "user" {
		t.Fatalf("set-category: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "set-category", "commitment", cm.ID, "--none")
	if a.Category == nil || a.Category.Category != nil {
		t.Fatalf("set-category none: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "set-category", "commitment", cm.ID, "--category", rent.ID)
	c.json(adminToken, &a, "organisation", "add-label", "commitment", cm.ID, "--label", fixed.ID)
	if len(a.Labels) != 1 {
		t.Fatalf("add-label: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "remove-label", "commitment", cm.ID, "--label", fixed.ID)
	if len(a.Labels) != 0 || len(a.RemovedLabels) != 1 {
		t.Fatalf("remove-label: %+v", a)
	}
	c.fail(adminToken, 1, "not_found", "organisation", "remove-label", "commitment", cm.ID, "--label", shared.ID)
	rc, out, errb := c.run(adminToken, "organisation", "get", "commitment", cm.ID)
	if rc != 0 || !strings.Contains(out, "Rent [") || !strings.Contains(out, "removed label:") || !strings.Contains(out, "Joint [") {
		t.Fatalf("get text: %d %s %s", rc, out, errb)
	}
	c.json(adminToken, &a, "organisation", "reset-category", "commitment", cm.ID)
	if a.Category != nil {
		t.Fatalf("reset-category: %+v", a)
	}
	c.fail(adminToken, 2, "exactly one of", "organisation", "set-category", "commitment", cm.ID)
	c.fail(adminToken, 2, "--label is required", "organisation", "add-label", "commitment", cm.ID)
	c.fail(adminToken, 2, "object type must be", "organisation", "get", "bucket", cm.ID)
	c.fail(adminToken, 2, "object type", "organisation", "get")

	// remove-member, then delete: --reassign-to moves what is assigned.
	if rc, out, _ := c.run(adminToken, "buckets", "remove-member", bucket.ID, "--type", "commitment", "--object", cm.ID); rc != 0 || !strings.Contains(out, "removed commitment") {
		t.Fatalf("remove-member: %d %s", rc, out)
	}
	c.json(adminToken, &a, "organisation", "set-category", "commitment", cm.ID, "--category", leisure.ID)
	c.fail(adminToken, 1, "", "categories", "delete", leisure.ID)
	var del struct {
		Deleted    string `json:"deleted"`
		Reassigned int    `json:"reassigned"`
	}
	c.json(adminToken, &del, "categories", "delete", leisure.ID, "--reassign-to", rent.ID)
	if del.Deleted != leisure.ID || del.Reassigned != 1 {
		t.Fatalf("delete: %+v", del)
	}
	c.json(adminToken, &a, "organisation", "get", "commitment", cm.ID)
	if a.Category == nil || a.Category.Category == nil || a.Category.Category.ID != rent.ID {
		t.Fatalf("reassigned: %+v", a)
	}
	c.json(adminToken, &del, "buckets", "delete", bucket.ID)
	if del.Reassigned != 0 {
		t.Fatalf("delete bucket: %+v", del)
	}

	// help names every subcommand; the server enforces the grants.
	for _, cmd := range []string{"categories", "labels", "buckets", "organisation"} {
		rc, _, errb := c.run(adminToken, cmd, "help")
		if rc != 0 || !strings.Contains(errb, "ledger "+cmd) {
			t.Errorf("%s help: %d %s", cmd, rc, errb)
		}
	}
	if _, _, errb := c.run(adminToken, "buckets", "help"); !strings.Contains(errb, "add-member") {
		t.Errorf("buckets help: %s", errb)
	}
	if _, _, errb := c.run(adminToken, "categories", "help"); !strings.Contains(errb, "move") || strings.Contains(errb, "add-member") {
		t.Errorf("categories help: %s", errb)
	}
	if rc, out, _ := c.run(roToken, "categories", "list"); rc != 0 || !strings.Contains(out, "Household") {
		t.Errorf("read-only reads: %d %s", rc, out)
	}
	c.fail(roToken, 1, "forbidden", "labels", "create", "--name", "x")
	c.fail(roToken, 1, "forbidden", "organisation", "set-category", "commitment", cm.ID, "--none")
	c.fail(scopedTok, 1, "forbidden", "buckets", "list")
}

// TestCLIOrganisationObjectTypes assigns to each object type through the CLI.
// A transaction and an account need organisation:read and organisation:write.
// A merchant also needs the admin-only merchants grant, so the read-only role
// and a scoped token are refused.
func TestCLIOrganisationObjectTypes(t *testing.T) {
	c := newCLIFixture(t)
	b := importFakeBank(t, c.api)
	tx := b.tx(t, "COFFEE KIOSK")
	accs, err := b.facts.Accounts(context.Background(), b.conn.ID)
	if err != nil || len(accs) == 0 {
		t.Fatal(err)
	}
	txID, accID := string(tx.ID), string(accs[0].ID)

	var cat, lbl idVersion
	c.json(adminToken, &cat, "categories", "create", "--name", "Groceries")
	c.json(adminToken, &lbl, "labels", "create", "--name", "Regular")
	rec := c.api.do("POST", "/api/v1/merchants", `{"display_name":"Acme Shop"}`, map[string]string{"X-Test-User": c.api.ids["alice"]})
	if rec.Code != 201 {
		t.Fatalf("merchant: %d %s", rec.Code, rec.Body.String())
	}
	var mer idVersion
	if err := json.Unmarshal(rec.Body.Bytes(), &mer); err != nil {
		t.Fatal(err)
	}

	type assigned struct {
		ObjectType string `json:"object_type"`
		Category   *struct {
			Category *idVersion `json:"category"`
			Origin   string     `json:"origin"`
		} `json:"category"`
		Labels []struct {
			Label idVersion `json:"label"`
		} `json:"labels"`
	}
	inCategory := func(a assigned, id string) bool {
		return a.Category != nil && a.Category.Category != nil && a.Category.Category.ID == id && a.Category.Origin == "user"
	}

	// transaction: the administrator sets and reads; the read-only role reads and cannot set.
	var a assigned
	c.json(adminToken, &a, "organisation", "set-category", "transaction", txID, "--category", cat.ID)
	if a.ObjectType != "transaction" || !inCategory(a, cat.ID) {
		t.Fatalf("transaction set-category: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "get", "transaction", txID)
	if !inCategory(a, cat.ID) {
		t.Fatalf("transaction get: %+v", a)
	}
	if rc, out, errb := c.run(roToken, "organisation", "get", "transaction", txID); rc != 0 || !strings.Contains(out, "category") {
		t.Fatalf("read-only get on a transaction: %d %s %s", rc, out, errb)
	}
	c.fail(roToken, 1, "forbidden", "organisation", "set-category", "transaction", txID, "--none")
	c.fail(scopedTok, 1, "forbidden", "organisation", "get", "transaction", txID)

	// account: a category and a label, and the same refusals.
	c.json(adminToken, &a, "organisation", "set-category", "account", accID, "--category", cat.ID)
	if a.ObjectType != "account" || !inCategory(a, cat.ID) {
		t.Fatalf("account set-category: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "add-label", "account", accID, "--label", lbl.ID)
	if len(a.Labels) != 1 || a.Labels[0].Label.ID != lbl.ID {
		t.Fatalf("account add-label: %+v", a)
	}
	c.fail(roToken, 1, "forbidden", "organisation", "add-label", "account", accID, "--label", lbl.ID)
	c.fail(scopedTok, 1, "forbidden", "organisation", "get", "account", accID)

	// merchant: the administrator may do everything; the read-only role lacks
	// merchants:read, and a scoped token lacks organisation:read.
	mid := mer.ID
	c.json(adminToken, &a, "organisation", "set-category", "merchant", mid, "--category", cat.ID)
	if a.ObjectType != "merchant" || !inCategory(a, cat.ID) {
		t.Fatalf("merchant set-category: %+v", a)
	}
	c.json(adminToken, &a, "organisation", "add-label", "merchant", mid, "--label", lbl.ID)
	c.json(adminToken, &a, "organisation", "get", "merchant", mid)
	if len(a.Labels) != 1 || !inCategory(a, cat.ID) {
		t.Fatalf("merchant get: %+v", a)
	}
	c.fail(roToken, 1, "merchants:read", "organisation", "get", "merchant", mid)
	c.fail(roToken, 1, "forbidden", "organisation", "set-category", "merchant", mid, "--none")
	c.fail(scopedTok, 1, "forbidden", "organisation", "get", "merchant", mid)
	c.fail(scopedTok, 1, "forbidden", "organisation", "add-label", "merchant", mid, "--label", lbl.ID)
	// A token with the organisation grants but no merchants grant is refused
	// on every merchant write, naming merchants:write; other types are fine.
	c.fail(orgTok, 1, "merchants:write", "organisation", "set-category", "merchant", mid, "--none")
	c.fail(orgTok, 1, "merchants:write", "organisation", "reset-category", "merchant", mid)
	c.fail(orgTok, 1, "merchants:write", "organisation", "add-label", "merchant", mid, "--label", lbl.ID)
	c.fail(orgTok, 1, "merchants:write", "organisation", "remove-label", "merchant", mid, "--label", lbl.ID)
	c.json(orgTok, &a, "organisation", "get", "transaction", txID)
	c.json(orgTok, &a, "organisation", "add-label", "transaction", txID, "--label", lbl.ID)
	c.json(orgTok, &a, "organisation", "remove-label", "transaction", txID, "--label", lbl.ID)
	c.json(adminToken, &a, "organisation", "reset-category", "merchant", mid)
	if a.Category != nil || len(a.Labels) != 1 {
		t.Fatalf("merchant reset-category: %+v", a)
	}
	if _, _, errb := c.run(adminToken, "organisation", "help"); !strings.Contains(errb, "merchants grant") {
		t.Errorf("organisation help does not name the merchants grant: %s", errb)
	}
}

// TestCLIOrganisationPaging pages the organisation lists one item at a time:
// --limit and --cursor reach every item exactly once and give the same set as
// --all, the name prefix filters every page, and --all cannot follow a cursor.
func TestCLIOrganisationPaging(t *testing.T) {
	c := newCLIFixture(t)
	create := func(args ...string) {
		t.Helper()
		if rc, _, errb := c.run(adminToken, args...); rc != 0 {
			t.Fatalf("%v: %d %s", args, rc, errb)
		}
	}
	for _, n := range []string{"Alpha", "Alpine", "Beta"} {
		create("categories", "create", "--name", n)
	}
	for _, n := range []string{"Fix A", "Fix B", "Other"} {
		create("labels", "create", "--name", n)
	}
	var bk idVersion
	c.json(adminToken, &bk, "buckets", "create", "--name", "Joint")
	for _, n := range []string{"Gym", "Phone", "Insurance"} {
		var cm idVersion
		c.json(adminToken, &cm, "commitments", "create", "--name", n, "--kind", "subscription", "--amount", "10.00", "--currency", "EUR",
			"--frequency", "monthly", "--day", "1", "--start-date", "2026-01-01")
		create("buckets", "add-member", bk.ID, "--type", "commitment", "--object", cm.ID)
	}

	// walk follows the cursor one item at a time and returns each item seen.
	walk := func(args ...string) []string {
		t.Helper()
		var seen []string
		cursor := ""
		for range 10 {
			a := append(append([]string{}, args...), "--limit", "1")
			if cursor != "" {
				a = append(a, "--cursor", cursor)
			}
			var p struct {
				Items      []map[string]any `json:"items"`
				NextCursor *string          `json:"next_cursor"`
			}
			c.json(adminToken, &p, a...)
			if len(p.Items) != 1 {
				t.Fatalf("%v: a page of one gave %d items", a, len(p.Items))
			}
			seen = append(seen, canonical(t, p.Items[0]))
			if p.NextCursor == nil {
				return seen
			}
			cursor = *p.NextCursor
		}
		t.Fatalf("%v: more than ten pages", args)
		return nil
	}
	whole := func(args ...string) []string {
		t.Helper()
		var p struct {
			Items []map[string]any `json:"items"`
		}
		c.json(adminToken, &p, append(append([]string{}, args...), "--all")...)
		var out []string
		for _, it := range p.Items {
			out = append(out, canonical(t, it))
		}
		return out
	}
	same := func(want int, args ...string) {
		t.Helper()
		got, all := walk(args...), whole(args...)
		sort.Strings(got)
		sort.Strings(all)
		if len(all) != want || strings.Join(got, "\n") != strings.Join(all, "\n") {
			t.Fatalf("%v: paged %d items %v, --all %d items %v (want %d)", args, len(got), got, len(all), all, want)
		}
	}
	same(2, "categories", "list", "--name-prefix", "Al")
	same(3, "categories", "list")
	same(2, "labels", "list", "--name-prefix", "Fix")
	same(3, "labels", "list")
	same(1, "buckets", "list", "--name-prefix", "Jo")
	same(3, "buckets", "members", bk.ID)

	// the text output says where the next page starts, and --all says so when it is not needed.
	if rc, out, _ := c.run(adminToken, "categories", "list", "--name-prefix", "Al", "--limit", "1"); rc != 0 || !strings.Contains(out, "more: rerun with --cursor") {
		t.Errorf("text page has no next-page hint: %d %s", rc, out)
	}
	if rc, out, _ := c.run(adminToken, "buckets", "members", bk.ID, "--all"); rc != 0 || strings.Contains(out, "more: rerun") {
		t.Errorf("--all still hints at more pages: %d %s", rc, out)
	}

	// --all and --cursor cannot be combined, and a garbage cursor is refused.
	c.fail(adminToken, 2, "cannot be combined", "categories", "list", "--all", "--cursor", "x")
	c.fail(adminToken, 2, "cannot be combined", "buckets", "members", bk.ID, "--all", "--cursor", "x")
	if rc, _, errb := c.run(adminToken, "labels", "list", "--limit", "1", "--cursor", "not-a-cursor"); rc == 0 || errb == "" {
		t.Errorf("a garbage cursor was accepted: %d %s", rc, errb)
	}
}

// canonical renders one decoded item with sorted keys, so two reads of the same
// item compare equal.
func canonical(t *testing.T, item map[string]any) string {
	t.Helper()
	b, err := json.Marshal(item)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

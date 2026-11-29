package decisions_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	decstore "github.com/aurimasniekis/go-ledger/internal/store/decisions"
)

// Consents with attestations, read by ID and by page, and revoked by ID (task
// S9, ADR-0066 point 8).

func consentIDs(cs []decisions.Consent) []string {
	out := make([]string, len(cs))
	for i, c := range cs {
		out[i] = c.ID
	}
	return out
}

func TestGrantConsentRecordsAttestations(t *testing.T) {
	f := newFixture(t, false)
	c, err := f.ds.GrantConsent(f.ctx, alice, decisions.NewConsent{Provider: "openrouter", Purpose: decisions.TaskCategorisation, Terms: " terms-v1 ",
		Fields: []decisions.Field{decisions.FieldDescription}, Attestations: []decisions.Attestation{decisions.AttestZDROnly, decisions.AttestNoDataCollection}})
	if err != nil {
		t.Fatal(err)
	}
	want := []decisions.Attestation{decisions.AttestNoDataCollection, decisions.AttestZDROnly}
	if !slices.Equal(c.Attestations, want) || c.Terms != "terms-v1" {
		t.Fatalf("granted %+v", c)
	}
	got, err := f.ds.Consent(f.ctx, c.ID)
	if err != nil || !slices.Equal(got.Attestations, want) || got.Provider != "openrouter" || got.GrantedBy != alice || got.Version != 1 {
		t.Fatalf("read back %+v %v", got, err)
	}
	// None given: an empty list, never nil.
	n, err := f.ds.Grant(f.ctx, alice, "openai", decisions.TaskAlerts, "v1", []decisions.Field{decisions.FieldDescription})
	if err != nil || n.Attestations == nil || len(n.Attestations) != 0 {
		t.Fatalf("plain grant %+v %v", n, err)
	}
	if got, _ = f.ds.Consent(f.ctx, n.ID); got.Attestations == nil || len(got.Attestations) != 0 {
		t.Errorf("stored empty attestations read back as %v", got.Attestations)
	}
	// Refused: another provider's code, repeated, unknown. Nothing is stored.
	for name, a := range map[string]struct {
		provider string
		in       []decisions.Attestation
	}{
		"not defined for the provider": {"anthropic", []decisions.Attestation{decisions.AttestZDROnly}},
		"repeated":                     {"openrouter", []decisions.Attestation{decisions.AttestZDROnly, decisions.AttestZDROnly}},
		"unknown":                      {"openrouter", []decisions.Attestation{"safe"}},
	} {
		if _, err := f.ds.GrantConsent(f.ctx, alice, decisions.NewConsent{Provider: a.provider, Purpose: decisions.TaskLabelSuggestion, Terms: "v", Fields: []decisions.Field{decisions.FieldDescription}, Attestations: a.in}); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	all, _ := f.ds.Consents(f.ctx)
	if len(all) != 2 {
		t.Errorf("%d consents stored, want 2", len(all))
	}
}

// The audit entry names the provider, purpose, fields and attestations, and
// never the terms text or anything else a person typed.
func TestConsentAuditNamesNeverValues(t *testing.T) {
	f := newFixture(t, false)
	const sentinel = "SENTINEL-consent-terms-text"
	c, err := f.ds.GrantConsent(f.ctx, alice, decisions.NewConsent{Provider: "openrouter", Purpose: decisions.TaskCategorisation, Terms: sentinel,
		Fields: []decisions.Field{decisions.FieldDescription, decisions.FieldAmount}, Attestations: []decisions.Attestation{decisions.AttestZDROnly}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ds.RevokeConsent(f.ctx, alice, c.ID); err != nil {
		t.Fatal(err)
	}
	if len(f.rec.events) != 2 {
		t.Fatalf("%d audit events, want 2", len(f.rec.events))
	}
	for _, e := range f.rec.events {
		if e.TargetType != "decision_consent" || e.TargetID != c.ID || e.Details["provider"] != "openrouter" || e.Details["purpose"] != "categorisation" ||
			e.Details["fields"] != "description,amount" || e.Details["attestations"] != "zdr_only" {
			t.Errorf("%s: %+v", e.Action, e)
		}
		for k, v := range e.Details {
			if strings.Contains(v, sentinel) {
				t.Errorf("%s detail %s carries the terms text", e.Action, k)
			}
		}
	}
	if f.rec.events[0].Action != audit.DecisionConsentGranted || f.rec.events[1].Action != audit.DecisionConsentRevoked {
		t.Errorf("actions %s, %s", f.rec.events[0].Action, f.rec.events[1].Action)
	}
}

// The schema allows granted_by_kind = 'system' (migration 0031), so the
// service is where "a person grants" is enforced (ADR-0060 N5): a refused grant
// writes no consent and no audit entry.
func TestServiceRefusesASystemGrantAgainstTheRealStore(t *testing.T) {
	f := newFixture(t, false)
	svc := decisions.NewConsentService(f.ds)
	nc := decisions.NewConsent{Provider: "openai", Purpose: decisions.TaskAlerts, Terms: "v1", Fields: []decisions.Field{decisions.FieldDescription}}
	for _, a := range []audit.Actor{audit.System, {Kind: audit.ActorAnonymous}, {Kind: audit.ActorUser}} {
		if _, err := svc.Grant(f.ctx, a, nc); !errors.Is(err, decisions.ErrConsentActor) {
			t.Errorf("%+v: %v", a, err)
		}
	}
	if all, _ := f.ds.Consents(f.ctx); len(all) != 0 || len(f.rec.events) != 0 {
		t.Errorf("%d consents and %d audit events after refused grants", len(all), len(f.rec.events))
	}
	if _, err := svc.Grant(f.ctx, alice, nc); err != nil {
		t.Errorf("a person: %v", err)
	}
}

func TestRevokeConsentByID(t *testing.T) {
	f := newFixture(t, false)
	c, err := f.ds.Grant(f.ctx, alice, "typesafe", decisions.TaskPaymentMatching, "v1", decisions.Permitted())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ds.RevokeConsent(f.ctx, alice, "01JD3Y4C8V9M2Q7W5R6T0XZZZZ"); !errors.Is(err, resource.ErrNotFound) {
		t.Fatalf("unknown ID: %v", err)
	}
	r, err := f.ds.RevokeConsent(f.ctx, alice, c.ID)
	if err != nil || r.Active() || r.Version != 2 || r.RevokedBy == nil || r.RevokedBy.UserID != alice.UserID || r.GrantedBy != alice {
		t.Fatalf("revoke %+v %v", r, err)
	}
	if _, ok, _ := f.ds.Granted(f.ctx, "typesafe", decisions.TaskPaymentMatching); ok {
		t.Error("a revoked consent still counts")
	}
	if _, err := f.ds.RevokeConsent(f.ctx, alice, c.ID); !errors.Is(err, decisions.ErrConsentRevoked) {
		t.Fatalf("second revoke: %v", err)
	}
	if len(f.rec.events) != 2 {
		t.Errorf("%d audit events, want grant and one revoke", len(f.rec.events))
	}
	// A new consent for the pair is allowed after a revocation.
	if _, err := f.ds.Grant(f.ctx, alice, "typesafe", decisions.TaskPaymentMatching, "v2", decisions.Permitted()); err != nil {
		t.Errorf("grant after revoke: %v", err)
	}
	if got, err := f.ds.Consent(f.ctx, c.ID); err != nil || got.Active() {
		t.Errorf("the revoked consent must stay: %+v %v", got, err)
	}
	if _, err := f.ds.Consent(f.ctx, "01JD3Y4C8V9M2Q7W5R6T0XZZZZ"); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("unknown consent: %v", err)
	}
}

// The list keeps the order consents were written in when they were granted at
// the same instant, even when their random identifiers sort the other way (the
// store's clock here never moves), and pages by it.
func TestListConsentsOrderFiltersAndPages(t *testing.T) {
	f := newFixture(t, false)
	n := 100
	ds := decstore.New(f.db, f.rec, func() time.Time { return t0 }, func() string { n--; return fmt.Sprintf("01JD3Y4C8V9M2Q7W5R6T0XZ%03d", n)[:26] })
	combos := [][2]string{{"openai", "alerts"}, {"anthropic", "alerts"}, {"openai", "categorisation"}, {"typesafe", "payment_matching"}, {"openrouter", "label_suggestion"}}
	var written []string
	for _, c := range combos {
		g, err := ds.Grant(f.ctx, alice, c[0], decisions.TaskName(c[1]), "v1", []decisions.Field{decisions.FieldDescription})
		if err != nil {
			t.Fatal(err)
		}
		written = append(written, g.ID)
	}
	if sorted := slices.Sorted(slices.Values(written)); slices.Equal(sorted, written) {
		t.Fatal("the identifiers sort in write order: the test would not prove the tie-break")
	}
	if _, err := ds.RevokeConsent(f.ctx, alice, written[1]); err != nil {
		t.Fatal(err)
	}
	all, err := ds.ListConsents(f.ctx, decisions.ConsentFilter{})
	if err != nil || !slices.Equal(consentIDs(all), written) {
		t.Fatalf("order %v, want write order %v (%v)", consentIDs(all), written, err)
	}
	if old, _ := ds.Consents(f.ctx); !slices.Equal(consentIDs(old), written) {
		t.Errorf("Consents order %v", consentIDs(old))
	}
	// Keyset paging by (granted_at, rowid), two at a time.
	var paged []string
	after := ""
	for range 10 {
		page, err := ds.ListConsents(f.ctx, decisions.ConsentFilter{After: after, Limit: 2})
		if err != nil {
			t.Fatal(err)
		}
		if len(page) == 0 {
			break
		}
		paged = append(paged, consentIDs(page)...)
		after = page[len(page)-1].ID
	}
	if !slices.Equal(paged, written) {
		t.Errorf("paged %v, want %v", paged, written)
	}
	if _, err := ds.ListConsents(f.ctx, decisions.ConsentFilter{After: "01JD3Y4C8V9M2Q7W5R6T0XZZZZ"}); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("unknown cursor: %v", err)
	}
	count := func(fl decisions.ConsentFilter) int {
		cs, err := ds.ListConsents(f.ctx, fl)
		if err != nil {
			t.Fatal(err)
		}
		return len(cs)
	}
	for name, c := range map[string]struct {
		f    decisions.ConsentFilter
		want int
	}{
		"active":           {decisions.ConsentFilter{State: decisions.ConsentActive}, 4},
		"revoked":          {decisions.ConsentFilter{State: decisions.ConsentRevoked}, 1},
		"provider":         {decisions.ConsentFilter{Provider: "openai"}, 2},
		"purpose":          {decisions.ConsentFilter{Purpose: decisions.TaskAlerts}, 2},
		"provider+purpose": {decisions.ConsentFilter{Provider: "openai", Purpose: decisions.TaskAlerts}, 1},
		"none match":       {decisions.ConsentFilter{Provider: "typesafe", Purpose: decisions.TaskAlerts}, 0},
	} {
		if got := count(c.f); got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
}

// What a consent attested cannot be edited afterwards, like the rest of it.
func TestDatabaseFreezesAttestations(t *testing.T) {
	f := newFixture(t, false)
	c, err := f.ds.GrantConsent(f.ctx, alice, decisions.NewConsent{Provider: "openrouter", Purpose: decisions.TaskAlerts, Terms: "v1",
		Fields: []decisions.Field{decisions.FieldDescription}, Attestations: []decisions.Attestation{decisions.AttestZDROnly}})
	if err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) error {
		return f.db.WriteTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error { _, err := tx.ExecContext(ctx, q, args...); return err })
	}
	for name, q := range map[string]string{
		"widen attestations": "UPDATE decision_consents SET attestations = '[\"no_data_collection\",\"zdr_only\"]'",
		"drop attestations":  "UPDATE decision_consents SET attestations = '[]'",
		"not an array":       "INSERT INTO decision_consents (id, provider, purpose, terms, fields, attestations, granted_by_kind, granted_at) VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZBN9', 'openai', 'alerts', 'x', '[\"description\"]', '{}', 'user', '2026-11-01T09:00:00.000000000Z')",
	} {
		if err := exec(q); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if got, _ := f.ds.Consent(f.ctx, c.ID); !slices.Equal(got.Attestations, []decisions.Attestation{decisions.AttestZDROnly}) {
		t.Errorf("attestations changed: %v", got.Attestations)
	}
	if _, err := f.ds.RevokeConsent(f.ctx, alice, c.ID); err != nil {
		t.Errorf("revoking still works: %v", err)
	}
}

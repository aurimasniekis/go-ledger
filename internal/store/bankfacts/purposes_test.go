package bankfacts_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

var purposeActor = audit.Actor{Kind: audit.ActorUser, UserID: "01JZ0000000000000000000077"}

func purposeAccount(code string, kind banking.AccountPurpose) banking.Account {
	return banking.Account{ExternalID: "kind-hash", Name: "Kind account", Currency: money.MustParseCurrency("EUR"), TypeCode: code, Purpose: kind}
}

func (e *env) storedPurposeAccount(conn banking.Connection) banking.StoredAccount {
	e.t.Helper()
	accs, err := e.facts.Accounts(e.ctx, conn.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	for _, a := range accs {
		if a.ExternalID == "kind-hash" {
			return a
		}
	}
	e.t.Fatal("the kind account is not stored")
	return banking.StoredAccount{}
}

func (e *env) purposeAudit(action audit.Action) []string {
	e.t.Helper()
	var out []string
	err := e.db.ReadTx(e.ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT details FROM audit_log WHERE action = ? ORDER BY seq", string(action))
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var d string
			if err := rows.Scan(&d); err != nil {
				return err
			}
			out = append(out, d)
		}
		return rows.Err()
	})
	if err != nil {
		e.t.Fatal(err)
	}
	return out
}

// The provider's code and kind are bank facts: stored on every import like
// product, updated when the bank changes them, and day_to_day with no code when
// the bank reports none (ADR-0093).
func TestAccountPurposeFactsFollowTheBank(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	up := func(a banking.Account) banking.AccountUpsert {
		t.Helper()
		ups, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{a}, e.clock.now)
		if err != nil {
			t.Fatal(err)
		}
		return ups[0]
	}
	if u := up(purposeAccount("CACC", banking.PurposeDayToDay)); u.Outcome != banking.OutcomeInserted {
		t.Fatalf("outcome %v", u.Outcome)
	}
	if a := e.storedPurposeAccount(conn); a.TypeCode != "CACC" || a.Purpose != banking.PurposeDayToDay || a.PurposeOverride != nil || a.EffectivePurpose() != banking.PurposeDayToDay || a.PurposeSource() != banking.PurposeSourceProvider {
		t.Fatalf("stored %q %q %v", a.TypeCode, a.Purpose, a.PurposeOverride)
	}
	if u := up(purposeAccount("CACC", banking.PurposeDayToDay)); u.Outcome != banking.OutcomeUnchanged {
		t.Errorf("same facts: outcome %v", u.Outcome)
	}
	if u := up(purposeAccount("SVGS", banking.PurposeSavings)); u.Outcome != banking.OutcomeUpdated {
		t.Errorf("a changed code: outcome %v", u.Outcome)
	}
	if a := e.storedPurposeAccount(conn); a.TypeCode != "SVGS" || a.Purpose != banking.PurposeSavings {
		t.Errorf("after the bank changed it: %q %q", a.TypeCode, a.Purpose)
	}
	// The bank stops reporting a type: no code, day_to_day (never a stale code).
	if u := up(purposeAccount("", "")); u.Outcome != banking.OutcomeUpdated {
		t.Errorf("an absent code: outcome %v", u.Outcome)
	}
	if a := e.storedPurposeAccount(conn); a.TypeCode != "" || a.Purpose != banking.PurposeDayToDay || a.DefaultPurpose() != banking.PurposeDayToDay {
		t.Errorf("absent: %q %q", a.TypeCode, a.Purpose)
	}
	// A present code with a provider purpose that is not one: other.
	if u := up(purposeAccount("TRAN", "not-a-purpose")); u.Outcome != banking.OutcomeUpdated {
		t.Errorf("a present code, invalid purpose: outcome %v", u.Outcome)
	}
	if a := e.storedPurposeAccount(conn); a.TypeCode != "TRAN" || a.Purpose != banking.PurposeOther {
		t.Errorf("present code, invalid purpose: %q %q", a.TypeCode, a.Purpose)
	}
}

// The person's correction is kept apart from the bank's fact: a refresh updates
// the provider's code and leaves the correction, and the correction follows the
// account to another connection of the same provider (a reconnect).
func TestAccountPurposeOverrideSurvivesImportAndReconnect(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("CACC", banking.PurposeDayToDay)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	acc := e.storedPurposeAccount(conn)

	later := e.clock.now.Add(time.Hour)
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, acc.ID, banking.PurposeCreditCard, later, 0); err != nil {
		t.Fatal(err)
	}
	got := e.storedPurposeAccount(conn)
	if got.PurposeOverride == nil || got.PurposeOverride.Purpose != banking.PurposeCreditCard || got.PurposeOverride.SetBy.UserID != purposeActor.UserID || !got.PurposeOverride.SetAt.Equal(later) {
		t.Fatalf("override %+v", got.PurposeOverride)
	}
	// The bank fact is untouched by the correction.
	if got.TypeCode != "CACC" || got.Purpose != banking.PurposeDayToDay || got.EffectivePurpose() != banking.PurposeCreditCard || got.PurposeSource() != banking.PurposeSourceUser {
		t.Errorf("fact %q %q effective %q source %q", got.TypeCode, got.Purpose, got.EffectivePurpose(), got.PurposeSource())
	}

	// A refresh where the bank now says SVGS updates the fact, not the word.
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("SVGS", banking.PurposeSavings)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	got = e.storedPurposeAccount(conn)
	if got.TypeCode != "SVGS" || got.Purpose != banking.PurposeSavings || got.EffectivePurpose() != banking.PurposeCreditCard {
		t.Errorf("after refresh: %q %q effective %q", got.TypeCode, got.Purpose, got.EffectivePurpose())
	}

	// Reconnect: the same provider account (external id) reported by a new
	// connection is the same row, so the correction stays.
	other, _ := e.connect("s2")
	ups, err := e.facts.UpsertAccounts(e.ctx, other.ID, []banking.Account{purposeAccount("SVGS", banking.PurposeSavings)}, e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	if ups[0].ID != acc.ID || ups[0].Outcome != banking.OutcomeMoved {
		t.Fatalf("reconnect upsert %+v, want the same account moved", ups[0])
	}
	if moved := e.storedPurposeAccount(other); moved.EffectivePurpose() != banking.PurposeCreditCard || moved.PurposeSource() != banking.PurposeSourceUser {
		t.Errorf("after reconnect: %q %q", moved.EffectivePurpose(), moved.PurposeSource())
	}
}

// Set and reset are last-write-wins, audited with the old and new kind and no
// account text, and a reset of an account without a correction is a no-op.
func TestAccountPurposeSetResetAuditAndErrors(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("CACC", banking.PurposeDayToDay)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	id := e.storedPurposeAccount(conn).ID

	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, id, e.clock.now, 1); !errors.Is(err, banking.ErrNoChoice) {
		t.Errorf("a reset without a correction: %v", err)
	}
	if n := len(e.purposeAudit(audit.BankAccountPurposeReset)); n != 0 {
		t.Errorf("a reset without a correction wrote %d audit entries", n)
	}
	for i, k := range []banking.AccountPurpose{banking.PurposeSavings, banking.PurposeLoan} {
		if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, id, k, e.clock.now, int64(i)); err != nil {
			t.Fatal(err)
		}
	}
	if got := e.storedPurposeAccount(conn); got.EffectivePurpose() != banking.PurposeLoan {
		t.Errorf("last write: %q", got.EffectivePurpose())
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, id, e.clock.now, 2); err != nil {
		t.Fatal(err)
	}
	if got := e.storedPurposeAccount(conn); got.PurposeOverride != nil || got.EffectivePurpose() != banking.PurposeDayToDay {
		t.Errorf("after reset: %+v effective %q", got.PurposeOverride, got.EffectivePurpose())
	}
	sets, resets := e.purposeAudit(audit.BankAccountPurposeSet), e.purposeAudit(audit.BankAccountPurposeReset)
	if len(sets) != 2 || len(resets) != 1 {
		t.Fatalf("audit entries: %d set, %d reset", len(sets), len(resets))
	}
	for _, c := range []struct{ got, want string }{
		{sets[0], `"purpose":"savings"`}, {sets[0], `"previous":"day_to_day"`}, {sets[0], `"default_purpose":"day_to_day"`},
		{sets[1], `"previous":"savings"`}, {resets[0], `"previous":"loan"`}, {resets[0], `"purpose":"day_to_day"`},
	} {
		if !strings.Contains(c.got, c.want) {
			t.Errorf("audit details %s lack %s", c.got, c.want)
		}
	}

	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, id, "bogus", e.clock.now, 0); err == nil {
		t.Error("an invalid kind was accepted")
	}
	unknown := banking.AccountID("01JZ0000000000000000000999")
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, unknown, banking.PurposeOther, e.clock.now, 0); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("set on an unknown account: %v", err)
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, unknown, e.clock.now, 1); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("reset on an unknown account: %v", err)
	}
	if n := e.count("bank_account_purposes"); n != 0 {
		t.Errorf("%d correction rows left", n)
	}
}

// A purge counts the corrections it removes (in the plan and the audit entry)
// and leaves no row behind.
func TestPurgeRemovesAccountPurposeCorrections(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("CACC", banking.PurposeDayToDay)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, e.storedPurposeAccount(conn).ID, banking.PurposeSavings, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	d, err := e.facts.DisconnectConnection(e.ctx, conn.ID, e.version(conn), e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := e.purge(conn.ID, d.Version)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Removed.AccountPurposes != 1 || plan.Removed.Total() != 1 {
		t.Errorf("removed %+v", plan.Removed)
	}
	if n := e.count("bank_account_purposes"); n != 0 {
		t.Errorf("%d corrections after the purge", n)
	}
	if got := e.purposeAudit(audit.BankConnectionPurged); len(got) != 1 || !strings.Contains(got[0], `"account_purposes_removed":"1"`) {
		t.Errorf("purge audit %v", got)
	}
}

// The counting settings default to day_to_day only, are versioned and
// audited with the previous value, and refuse an unknown purpose.
func TestPurposeCountingSettings(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	list := func() map[banking.AccountPurpose]banking.PurposeSetting {
		t.Helper()
		l, err := e.facts.PurposeSettings(e.ctx)
		if err != nil || len(l) != len(banking.AccountPurposes()) {
			t.Fatalf("settings %v: %v", l, err)
		}
		m := map[banking.AccountPurpose]banking.PurposeSetting{}
		for i, s := range l {
			if s.Purpose != banking.AccountPurposes()[i] {
				t.Errorf("order: %s at %d", s.Purpose, i)
			}
			m[s.Purpose] = s
		}
		return m
	}
	for p, s := range list() {
		if !s.Default || s.CountsTowardBalance != (p == banking.PurposeDayToDay) || !s.SetAt.IsZero() {
			t.Errorf("default %s: %+v", p, s)
		}
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, true, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, false, e.clock.now, 1); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeDayToDay, false, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	m := list()
	if s := m[banking.PurposeSavings]; s.Default || s.CountsTowardBalance || s.SetAt.IsZero() {
		t.Errorf("savings %+v", s)
	}
	if s := m[banking.PurposeDayToDay]; s.Default || s.CountsTowardBalance {
		t.Errorf("day_to_day %+v", s)
	}
	if s := m[banking.PurposeLoan]; !s.Default || s.CountsTowardBalance {
		t.Errorf("loan %+v", s)
	}
	got := e.purposeAudit(audit.AccountPurposeCountingSet)
	if len(got) != 3 || !strings.Contains(got[0], `"previous":"default"`) || !strings.Contains(got[1], `"previous":"true"`) || !strings.Contains(got[1], `"counts":"false"`) {
		t.Errorf("audit %v", got)
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, "bogus", true, e.clock.now, 0); err == nil {
		t.Error("an invalid purpose was accepted")
	}
	// Owed purposes never count: turning one on is refused (ADR-0093).
	for _, p := range []banking.AccountPurpose{banking.PurposeCreditCard, banking.PurposeLoan} {
		if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, p, true, e.clock.now, 0); err == nil {
			t.Errorf("%s was set to count", p)
		}
	}
	// The default value while a purpose has the default stores nothing.
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeEmergencyFund, false, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeLoan, false, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	m = list()
	if s := m[banking.PurposeEmergencyFund]; !s.Default || s.Version != 0 || s.CountsTowardBalance {
		t.Errorf("emergency fund after writing its default %+v", s)
	}
	if s := m[banking.PurposeLoan]; !s.Default || s.Version != 0 {
		t.Errorf("loan after writing its default %+v", s)
	}
	if got := e.purposeAudit(audit.AccountPurposeCountingSet); len(got) != 3 {
		t.Errorf("audit after no-ops %v", got)
	}
}

func conflictOf(t *testing.T, err error) *resource.VersionConflictError {
	t.Helper()
	var vc *resource.VersionConflictError
	if !errors.As(err, &vc) {
		t.Fatalf("want a version conflict, got %v", err)
	}
	return vc
}

// The person's purpose is versioned like the own-transfer mark: a first choice
// takes no version, replacing or resetting needs the current one, a stale one
// conflicts and changes nothing, and the same purpose again is a no-op.
func TestAccountPurposeVersions(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("CACC", banking.PurposeDayToDay)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	id := e.storedPurposeAccount(conn).ID
	set := func(p banking.AccountPurpose, expected int64) error {
		return e.facts.SetAccountPurpose(e.ctx, purposeActor, id, p, e.clock.now, expected)
	}
	version := func() int64 {
		if o := e.storedPurposeAccount(conn).PurposeOverride; o != nil {
			return o.Version
		}
		return 0
	}
	if vc := conflictOf(t, set(banking.PurposeSavings, 3)); vc.Expected != 3 || vc.Current != 0 {
		t.Errorf("replace without a choice: %+v", vc)
	}
	if err := set(banking.PurposeSavings, 0); err != nil || version() != 1 {
		t.Fatalf("first choice: %v version %d", err, version())
	}
	if vc := conflictOf(t, set(banking.PurposeLoan, 0)); vc.Current != 1 {
		t.Errorf("a choice exists, no version named: %+v", vc)
	}
	if vc := conflictOf(t, set(banking.PurposeLoan, 7)); vc.Current != 1 {
		t.Errorf("stale: %+v", vc)
	}
	if got := e.storedPurposeAccount(conn).EffectivePurpose(); got != banking.PurposeSavings {
		t.Errorf("a refused write changed the purpose to %q", got)
	}
	// The same purpose again: no audit row, no version bump.
	if err := set(banking.PurposeSavings, 1); err != nil || version() != 1 || len(e.purposeAudit(audit.BankAccountPurposeSet)) != 1 {
		t.Errorf("same purpose: %v version %d audit %d", err, version(), len(e.purposeAudit(audit.BankAccountPurposeSet)))
	}
	if err := set(banking.PurposeLoan, 1); err != nil || version() != 2 {
		t.Fatalf("replace: %v version %d", err, version())
	}
	if vc := conflictOf(t, e.facts.ResetAccountPurpose(e.ctx, purposeActor, id, e.clock.now, 1)); vc.Current != 2 {
		t.Errorf("stale reset: %+v", vc)
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, id, e.clock.now, 2); err != nil || version() != 0 {
		t.Fatalf("reset: %v", err)
	}
	// A new choice after a reset continues from the removed one's version.
	if err := set(banking.PurposeLoan, 0); err != nil || version() != 3 {
		t.Fatalf("after reset: %v version %d", err, version())
	}
}

// The counting setting is versioned the same way and can be deleted back to its
// default.
func TestPurposeCountingVersionsAndReset(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	set := func(c bool, expected int64) error {
		return e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, c, e.clock.now, expected)
	}
	version := func() int64 {
		l, err := e.facts.PurposeSettings(e.ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range l {
			if s.Purpose == banking.PurposeSavings {
				return s.Version
			}
		}
		return -1
	}
	if err := e.facts.ResetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, e.clock.now, 1); !errors.Is(err, banking.ErrNoChoice) {
		t.Errorf("reset of a default: %v", err)
	}
	if vc := conflictOf(t, set(true, 2)); vc.Current != 0 {
		t.Errorf("replace a default: %+v", vc)
	}
	if err := set(true, 0); err != nil || version() != 1 {
		t.Fatalf("first: %v %d", err, version())
	}
	if vc := conflictOf(t, set(false, 0)); vc.Current != 1 {
		t.Errorf("no version named: %+v", vc)
	}
	if err := set(true, 1); err != nil || version() != 1 || len(e.purposeAudit(audit.AccountPurposeCountingSet)) != 1 {
		t.Errorf("same value: %v version %d audit %d", err, version(), len(e.purposeAudit(audit.AccountPurposeCountingSet)))
	}
	if err := set(false, 1); err != nil || version() != 2 {
		t.Fatalf("replace: %v %d", err, version())
	}
	if vc := conflictOf(t, e.facts.ResetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, e.clock.now, 1)); vc.Current != 2 {
		t.Errorf("stale reset: %+v", vc)
	}
	if err := e.facts.ResetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, e.clock.now, 2); err != nil {
		t.Fatal(err)
	}
	l, _ := e.facts.PurposeSettings(e.ctx)
	for _, s := range l {
		if s.Purpose == banking.PurposeSavings && (!s.Default || s.CountsTowardBalance || s.Version != 0) {
			t.Errorf("after reset: %+v", s)
		}
	}
	got := e.purposeAudit(audit.AccountPurposeCountingReset)
	if len(got) != 1 || !strings.Contains(got[0], `"previous":"false"`) {
		t.Errorf("reset audit %v", got)
	}
}

// A provider code that does not fit the column never fails an import: it is
// stored as no code, purpose day_to_day (the provider gave no usable type).
func TestUpsertAccountsDropsAnUnparseableTypeCode(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	for _, code := range []string{"CUR-ACC", "CURRENT ACCOUNT", "ÄBC", strings.Repeat("A", 40)} {
		if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount(code, "")}, e.clock.now); err != nil {
			t.Fatalf("code %q failed the import: %v", code, err)
		}
		if a := e.storedPurposeAccount(conn); a.TypeCode != "" || a.Purpose != banking.PurposeDayToDay || a.PurposeSource() != banking.PurposeSourceProvider {
			t.Errorf("code %q stored as %q / %q / %q", code, a.TypeCode, a.Purpose, a.PurposeSource())
		}
	}
}

// An account whose type has never been read (from before the type was stored)
// is not_read with the default day_to_day, counts as before, and switches to
// the provider default at its next successful import.
func TestAccountTypeNotReadYet(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("SVGS", banking.PurposeSavings)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	// What migration 0041 leaves on a row that existed before it.
	if err := e.exec("UPDATE bank_accounts SET provider_account_type = NULL, default_purpose = NULL"); err != nil {
		t.Fatal(err)
	}
	a := e.storedPurposeAccount(conn)
	if a.TypeRead() || a.PurposeSource() != banking.PurposeSourceNotRead || a.EffectivePurpose() != banking.PurposeDayToDay || a.DefaultPurpose() != banking.PurposeDayToDay {
		t.Fatalf("not read: read %v source %q effective %q", a.TypeRead(), a.PurposeSource(), a.EffectivePurpose())
	}
	// The person can still choose over it, and the choice wins.
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, a.ID, banking.PurposeLoan, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	if got := e.storedPurposeAccount(conn); got.PurposeSource() != banking.PurposeSourceUser || got.EffectivePurpose() != banking.PurposeLoan {
		t.Errorf("choice over not_read: %q %q", got.PurposeSource(), got.EffectivePurpose())
	}
	ups, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("SVGS", banking.PurposeSavings)}, e.clock.now)
	if err != nil || ups[0].Outcome != banking.OutcomeUpdated {
		t.Fatalf("import after migration: %v %+v", err, ups)
	}
	if got := e.storedPurposeAccount(conn); !got.TypeRead() || got.Purpose != banking.PurposeSavings || got.TypeCode != "SVGS" {
		t.Errorf("after import: %+v", got)
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, a.ID, e.clock.now, 1); err != nil {
		t.Fatal(err)
	}
	if got := e.storedPurposeAccount(conn); got.PurposeSource() != banking.PurposeSourceProvider || got.EffectivePurpose() != banking.PurposeSavings {
		t.Errorf("after reset: %q %q", got.PurposeSource(), got.EffectivePurpose())
	}
}

// The choice's set_at is when the person made it, read back in UTC: setting
// the same purpose again keeps it, a new choice moves it, an import leaves it
// and a reset removes it with the choice (it backs the API's purpose_set_at).
func TestAccountPurposeSetAt(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("CACC", banking.PurposeDayToDay)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	acc := e.storedPurposeAccount(conn)
	if acc.PurposeOverride != nil {
		t.Fatalf("a fresh account has a choice: %+v", acc.PurposeOverride)
	}
	setAt := func() time.Time {
		t.Helper()
		a := e.storedPurposeAccount(conn)
		if a.PurposeOverride == nil {
			t.Fatal("no choice")
		}
		return a.PurposeOverride.SetAt
	}

	first := time.Date(2026, 11, 2, 20, 20, 0, 0, time.FixedZone("UTC+2", 2*60*60))
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, acc.ID, banking.PurposeSavings, first, 0); err != nil {
		t.Fatal(err)
	}
	if got := setAt(); !got.Equal(first) || got.Location() != time.UTC {
		t.Fatalf("set_at %v (%v), want %v in UTC", got, got.Location(), first.UTC())
	}
	// The same purpose again is a no-op: the date stays the first choice's.
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, acc.ID, banking.PurposeSavings, first.Add(24*time.Hour), 1); err != nil {
		t.Fatal(err)
	}
	if got := setAt(); !got.Equal(first) {
		t.Errorf("the same purpose again moved set_at to %v", got)
	}
	// A different purpose is a new choice with its own date.
	second := first.Add(48 * time.Hour)
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, acc.ID, banking.PurposeEmergencyFund, second, 1); err != nil {
		t.Fatal(err)
	}
	if got := setAt(); !got.Equal(second) {
		t.Errorf("a new choice: set_at %v, want %v", got, second)
	}
	// An import refreshes the bank's facts and leaves the choice's date.
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{purposeAccount("SVGS", banking.PurposeSavings)}, e.clock.now.Add(72*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := setAt(); !got.Equal(second) {
		t.Errorf("after an import: set_at %v, want %v", got, second)
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, acc.ID, second.Add(time.Hour), 2); err != nil {
		t.Fatal(err)
	}
	if a := e.storedPurposeAccount(conn); a.PurposeOverride != nil {
		t.Errorf("a reset kept the choice: %+v", a.PurposeOverride)
	}
}

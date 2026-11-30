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
// product, updated when the bank changes them, and "other" with no code when
// the bank reports none.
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
	// The bank stops reporting a type: no code, other (never a stale code).
	if u := up(purposeAccount("", "")); u.Outcome != banking.OutcomeUpdated {
		t.Errorf("an absent code: outcome %v", u.Outcome)
	}
	if a := e.storedPurposeAccount(conn); a.TypeCode != "" || a.Purpose != banking.PurposeOther || a.DefaultPurpose() != banking.PurposeOther {
		t.Errorf("absent: %q %q", a.TypeCode, a.Purpose)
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
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, acc.ID, banking.PurposeCreditCard, later); err != nil {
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

	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, id, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if n := len(e.purposeAudit(audit.BankAccountPurposeReset)); n != 0 {
		t.Errorf("a reset without a correction wrote %d audit entries", n)
	}
	for _, k := range []banking.AccountPurpose{banking.PurposeSavings, banking.PurposeLoan} {
		if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, id, k, e.clock.now); err != nil {
			t.Fatal(err)
		}
	}
	if got := e.storedPurposeAccount(conn); got.EffectivePurpose() != banking.PurposeLoan {
		t.Errorf("last write: %q", got.EffectivePurpose())
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, id, e.clock.now); err != nil {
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

	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, id, "bogus", e.clock.now); err == nil {
		t.Error("an invalid kind was accepted")
	}
	unknown := banking.AccountID("01JZ0000000000000000000999")
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, unknown, banking.PurposeOther, e.clock.now); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("set on an unknown account: %v", err)
	}
	if err := e.facts.ResetAccountPurpose(e.ctx, purposeActor, unknown, e.clock.now); !errors.Is(err, banking.ErrNotFound) {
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
	if err := e.facts.SetAccountPurpose(e.ctx, purposeActor, e.storedPurposeAccount(conn).ID, banking.PurposeSavings, e.clock.now); err != nil {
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

// The counting settings default to day_to_day only, are last-write-wins and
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
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, true, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeSavings, false, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, banking.PurposeDayToDay, false, e.clock.now); err != nil {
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
	if err := e.facts.SetPurposeCounting(e.ctx, purposeActor, "bogus", true, e.clock.now); err == nil {
		t.Error("an invalid purpose was accepted")
	}
}

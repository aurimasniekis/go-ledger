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

var kindActor = audit.Actor{Kind: audit.ActorUser, UserID: "01JZ0000000000000000000077"}

func kindAccount(code string, kind banking.AccountKind) banking.Account {
	return banking.Account{ExternalID: "kind-hash", Name: "Kind account", Currency: money.MustParseCurrency("EUR"), TypeCode: code, Kind: kind}
}

func (e *env) storedKindAccount(conn banking.Connection) banking.StoredAccount {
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

func (e *env) kindAudit(action audit.Action) []string {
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
func TestAccountKindFactsFollowTheBank(t *testing.T) {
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
	if u := up(kindAccount("CACC", banking.KindCurrent)); u.Outcome != banking.OutcomeInserted {
		t.Fatalf("outcome %v", u.Outcome)
	}
	if a := e.storedKindAccount(conn); a.TypeCode != "CACC" || a.Kind != banking.KindCurrent || a.KindOverride != nil || a.EffectiveKind() != banking.KindCurrent || a.KindSource() != banking.KindSourceProvider {
		t.Fatalf("stored %q %q %v", a.TypeCode, a.Kind, a.KindOverride)
	}
	if u := up(kindAccount("CACC", banking.KindCurrent)); u.Outcome != banking.OutcomeUnchanged {
		t.Errorf("same facts: outcome %v", u.Outcome)
	}
	if u := up(kindAccount("SVGS", banking.KindSavings)); u.Outcome != banking.OutcomeUpdated {
		t.Errorf("a changed code: outcome %v", u.Outcome)
	}
	if a := e.storedKindAccount(conn); a.TypeCode != "SVGS" || a.Kind != banking.KindSavings {
		t.Errorf("after the bank changed it: %q %q", a.TypeCode, a.Kind)
	}
	// The bank stops reporting a type: no code, other (never a stale code).
	if u := up(kindAccount("", "")); u.Outcome != banking.OutcomeUpdated {
		t.Errorf("an absent code: outcome %v", u.Outcome)
	}
	if a := e.storedKindAccount(conn); a.TypeCode != "" || a.Kind != banking.KindOther || a.ProviderKind() != banking.KindOther {
		t.Errorf("absent: %q %q", a.TypeCode, a.Kind)
	}
}

// The person's correction is kept apart from the bank's fact: a refresh updates
// the provider's code and leaves the correction, and the correction follows the
// account to another connection of the same provider (a reconnect).
func TestAccountKindOverrideSurvivesImportAndReconnect(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{kindAccount("CACC", banking.KindCurrent)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	acc := e.storedKindAccount(conn)

	later := e.clock.now.Add(time.Hour)
	if err := e.facts.SetAccountKind(e.ctx, kindActor, acc.ID, banking.KindCredit, later); err != nil {
		t.Fatal(err)
	}
	got := e.storedKindAccount(conn)
	if got.KindOverride == nil || got.KindOverride.Kind != banking.KindCredit || got.KindOverride.SetBy.UserID != kindActor.UserID || !got.KindOverride.SetAt.Equal(later) {
		t.Fatalf("override %+v", got.KindOverride)
	}
	// The bank fact is untouched by the correction.
	if got.TypeCode != "CACC" || got.Kind != banking.KindCurrent || got.EffectiveKind() != banking.KindCredit || got.KindSource() != banking.KindSourceUser {
		t.Errorf("fact %q %q effective %q source %q", got.TypeCode, got.Kind, got.EffectiveKind(), got.KindSource())
	}

	// A refresh where the bank now says SVGS updates the fact, not the word.
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{kindAccount("SVGS", banking.KindSavings)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	got = e.storedKindAccount(conn)
	if got.TypeCode != "SVGS" || got.Kind != banking.KindSavings || got.EffectiveKind() != banking.KindCredit {
		t.Errorf("after refresh: %q %q effective %q", got.TypeCode, got.Kind, got.EffectiveKind())
	}

	// Reconnect: the same provider account (external id) reported by a new
	// connection is the same row, so the correction stays.
	other, _ := e.connect("s2")
	ups, err := e.facts.UpsertAccounts(e.ctx, other.ID, []banking.Account{kindAccount("SVGS", banking.KindSavings)}, e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	if ups[0].ID != acc.ID || ups[0].Outcome != banking.OutcomeMoved {
		t.Fatalf("reconnect upsert %+v, want the same account moved", ups[0])
	}
	if moved := e.storedKindAccount(other); moved.EffectiveKind() != banking.KindCredit || moved.KindSource() != banking.KindSourceUser {
		t.Errorf("after reconnect: %q %q", moved.EffectiveKind(), moved.KindSource())
	}
}

// Set and reset are last-write-wins, audited with the old and new kind and no
// account text, and a reset of an account without a correction is a no-op.
func TestAccountKindSetResetAuditAndErrors(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{kindAccount("CACC", banking.KindCurrent)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	id := e.storedKindAccount(conn).ID

	if err := e.facts.ResetAccountKind(e.ctx, kindActor, id, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if n := len(e.kindAudit(audit.BankAccountKindReset)); n != 0 {
		t.Errorf("a reset without a correction wrote %d audit entries", n)
	}
	for _, k := range []banking.AccountKind{banking.KindSavings, banking.KindLoan} {
		if err := e.facts.SetAccountKind(e.ctx, kindActor, id, k, e.clock.now); err != nil {
			t.Fatal(err)
		}
	}
	if got := e.storedKindAccount(conn); got.EffectiveKind() != banking.KindLoan {
		t.Errorf("last write: %q", got.EffectiveKind())
	}
	if err := e.facts.ResetAccountKind(e.ctx, kindActor, id, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if got := e.storedKindAccount(conn); got.KindOverride != nil || got.EffectiveKind() != banking.KindCurrent {
		t.Errorf("after reset: %+v effective %q", got.KindOverride, got.EffectiveKind())
	}
	sets, resets := e.kindAudit(audit.BankAccountKindSet), e.kindAudit(audit.BankAccountKindReset)
	if len(sets) != 2 || len(resets) != 1 {
		t.Fatalf("audit entries: %d set, %d reset", len(sets), len(resets))
	}
	for _, c := range []struct{ got, want string }{
		{sets[0], `"kind":"savings"`}, {sets[0], `"previous":"current"`}, {sets[0], `"provider_kind":"current"`},
		{sets[1], `"previous":"savings"`}, {resets[0], `"previous":"loan"`}, {resets[0], `"kind":"current"`},
	} {
		if !strings.Contains(c.got, c.want) {
			t.Errorf("audit details %s lack %s", c.got, c.want)
		}
	}

	if err := e.facts.SetAccountKind(e.ctx, kindActor, id, "bogus", e.clock.now); err == nil {
		t.Error("an invalid kind was accepted")
	}
	unknown := banking.AccountID("01JZ0000000000000000000999")
	if err := e.facts.SetAccountKind(e.ctx, kindActor, unknown, banking.KindOther, e.clock.now); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("set on an unknown account: %v", err)
	}
	if err := e.facts.ResetAccountKind(e.ctx, kindActor, unknown, e.clock.now); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("reset on an unknown account: %v", err)
	}
	if n := e.count("bank_account_kinds"); n != 0 {
		t.Errorf("%d correction rows left", n)
	}
}

// A purge counts the corrections it removes (in the plan and the audit entry)
// and leaves no row behind.
func TestPurgeRemovesAccountKindCorrections(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, _ := e.connect("s")
	if _, err := e.facts.UpsertAccounts(e.ctx, conn.ID, []banking.Account{kindAccount("CACC", banking.KindCurrent)}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	if err := e.facts.SetAccountKind(e.ctx, kindActor, e.storedKindAccount(conn).ID, banking.KindSavings, e.clock.now); err != nil {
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
	if plan.Removed.AccountKinds != 1 || plan.Removed.Total() != 1 {
		t.Errorf("removed %+v", plan.Removed)
	}
	if n := e.count("bank_account_kinds"); n != 0 {
		t.Errorf("%d corrections after the purge", n)
	}
	if got := e.kindAudit(audit.BankConnectionPurged); len(got) != 1 || !strings.Contains(got[0], `"account_kinds_removed":"1"`) {
		t.Errorf("purge audit %v", got)
	}
}

package settings

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// A guard sees the configuration before and after a write that changes
// something, and the principal the caller named; its refusal stores and
// audits nothing (ADR-0066 point 19a builds on it).
func TestGuardRunsBeforeTheCommit(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := open(t, baseConfig(t, env{}, ""), st)
	var calls, inTx []WriteContext
	refuse := false
	cancel := s.Guard(func(_ context.Context, w WriteContext) error {
		if w.InTx {
			inTx = append(inTx, w)
			return nil
		}
		calls = append(calls, w)
		if refuse {
			return &reg.ValidationError{Fields: []reg.FieldError{{Field: "auth.password.min_length", Message: "refused by the guard"}}}
		}
		return nil
	}, "auth")
	p := authz.UserPrincipal("01JD3Y4C8V9M2Q7W5R6T0XZBNA", authz.RoleAdministrator)
	p.SessionID, p.AuthMethod = "S", "oidc"
	if _, err := s.Update(ctx, admin, "auth", 1, patch("password.min_length", "14"), WriteOptions{Principal: &p}); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 1 || calls[0].Group != "auth" || calls[0].Before.Auth.Password.MinLength != 12 || calls[0].After.Auth.Password.MinLength != 14 ||
		calls[0].Principal.AuthMethod != "oidc" || calls[0].Actor != admin || !slices.Equal(calls[0].Changed, []string{"auth.password.min_length"}) {
		t.Fatalf("guard calls %+v", calls)
	}
	// It runs again inside the transaction, with the same view.
	if len(inTx) != 1 || inTx[0].After.Auth.Password.MinLength != 14 || inTx[0].Principal.AuthMethod != "oidc" ||
		!slices.Equal(inTx[0].Changed, calls[0].Changed) {
		t.Fatalf("guard calls inside the transaction %+v", inTx)
	}
	// Nothing changes: the guard does not run. Another group: not either.
	if _, err := s.Update(ctx, admin, "auth", 2, patch("password.min_length", "14")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Update(ctx, admin, "mcp", 1, patch("burst", "4")); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 1 {
		t.Fatalf("guard ran %d times", len(calls))
	}
	// A stale version is a conflict before any guard runs.
	if _, err := s.Update(ctx, admin, "auth", 1, patch("password.min_length", "15")); !isConflict(err, 1, 2) {
		t.Fatalf("stale version: %v", err)
	}
	if len(calls) != 1 {
		t.Fatal("the guard ran for a stale version")
	}
	// A refusal: nothing stored, nothing audited, the version stays; the
	// principal is the zero one when the caller names none.
	refuse = true
	events := len(st.events)
	_, err := s.Update(ctx, admin, "auth", 2, patch("password.min_length", "16"))
	var ve *reg.ValidationError
	if !errors.As(err, &ve) || ve.Fields[0].Field != "auth.password.min_length" {
		t.Fatalf("refusal: %v", err)
	}
	if calls[1].Principal.UserID != "" {
		t.Errorf("principal without WriteOptions: %+v", calls[1].Principal)
	}
	if len(st.events) != events || st.rows["auth"].Version != 2 || s.Snapshot().Config().Auth.Password.MinLength != 14 {
		t.Error("a refused write changed something")
	}
	if _, err := s.Reset(ctx, admin, "auth", 2); !errors.As(err, &ve) {
		t.Fatalf("a reset passes the guard too: %v", err)
	}
	refuse = false
	cancel()
	if _, err := s.Reset(ctx, admin, "auth", 2); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 3 || len(inTx) != 1 {
		t.Errorf("a cancelled or refusing guard ran: %d calls, %d inside the transaction", len(calls), len(inTx))
	}
}

// A refusal of the second call, inside the transaction, stores and audits
// nothing either (review R200 F4: the link is read again there).
func TestGuardRefusalInsideTheTransaction(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := open(t, baseConfig(t, env{}, ""), st)
	s.Guard(func(_ context.Context, w WriteContext) error {
		if w.InTx {
			return &reg.ValidationError{Fields: []reg.FieldError{{Field: "auth.password.enabled", Message: "changed meanwhile"}}}
		}
		return nil
	}, "auth")
	_, err := s.Update(ctx, admin, "auth", 1, patch("password.min_length", "14"))
	var ve *reg.ValidationError
	if !errors.As(err, &ve) {
		t.Fatalf("got %v", err)
	}
	if len(st.events) != 0 || st.rows["auth"].Version != 0 || s.Snapshot().Config().Auth.Password.MinLength != 12 {
		t.Error("a write refused inside the transaction changed something")
	}
}

// Exclusive holds the writes: a write started meanwhile waits for it.
func TestExclusiveHoldsWrites(t *testing.T) {
	ctx := context.Background()
	s := open(t, baseConfig(t, env{}, ""), newMemStore())
	done := make(chan error, 1)
	err := s.Exclusive(func(snap *Snapshot) error {
		if snap.Config().Auth.Password.MinLength != 12 {
			t.Error("Exclusive's snapshot is not the one in force")
		}
		go func() {
			_, err := s.Update(ctx, admin, "auth", 1, patch("password.min_length", "14"))
			done <- err
		}()
		select {
		case err := <-done:
			t.Errorf("a write ran inside Exclusive: %v", err)
		case <-time.After(100 * time.Millisecond):
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// The transaction decides the write again: when the stored state it sees is
// not what the guard approved, the write is refused as a version conflict.
func TestGuardedWriteRefusesAStoredStateThatChanged(t *testing.T) {
	ctx := context.Background()
	st := newMemStore()
	s := open(t, baseConfig(t, env{}, ""), st)
	s.Guard(func(context.Context, WriteContext) error {
		// Something outside the service changes the stored row (version
		// unchanged) between the dry run and the transaction.
		st.mu.Lock()
		st.rows["auth"] = reg.Stored{Name: "auth", Version: 1, Values: map[string]json.RawMessage{"password.min_length": json.RawMessage("20")}}
		st.mu.Unlock()
		return nil
	}, "auth")
	if _, err := s.Update(ctx, admin, "auth", 1, patch("session.idle_timeout", "\"10m\"")); !isConflict(err, 1, 1) {
		t.Fatalf("got %v", err)
	}
	if len(st.events) != 0 {
		t.Error("the refused write was audited")
	}
}

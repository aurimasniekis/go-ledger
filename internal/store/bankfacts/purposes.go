package bankfacts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// The person's correction of an account's purpose (task B8a) lives in
// bank_account_purposes, apart from the bank facts of bank_accounts: no import
// writes it, and it follows the account across a reconnect.

var _ banking.AccountPurposeStore = (*Store)(nil)

// attachPurposeOverrides fills in PurposeOverride of the connection's accounts.
func attachPurposeOverrides(ctx context.Context, tx *sql.Tx, id banking.ConnectionID, accounts []banking.StoredAccount) error {
	if len(accounts) == 0 {
		return nil
	}
	index := make(map[banking.AccountID]int, len(accounts))
	for i, a := range accounts {
		index[a.ID] = i
	}
	rows, err := tx.QueryContext(ctx, "SELECT account_id, purpose, set_by_kind, set_by_user, set_by_via, set_at, version FROM bank_account_purposes"+
		" WHERE account_id IN (SELECT id FROM bank_accounts WHERE connection_id = ?)", id)
	if err != nil {
		return fmt.Errorf("bankfacts: list account purposes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var aid, purpose, by, via string
		var user sql.Null[string]
		var at store.Timestamp
		var version int64
		if err := rows.Scan(&aid, &purpose, &by, &user, &via, &at, &version); err != nil {
			return fmt.Errorf("bankfacts: read account purpose: %w", err)
		}
		if i, ok := index[banking.AccountID(aid)]; ok {
			accounts[i].PurposeOverride = &banking.AccountPurposeOverride{Purpose: banking.AccountPurpose(purpose),
				SetBy: audit.Actor{Kind: audit.ActorKind(by), UserID: user.V, Via: audit.Via(via)}, SetAt: at.Time, Version: version}
		}
	}
	return rows.Err()
}

func purposeActor(actor audit.Actor) (purpose string, user any, via string) {
	switch actor.Kind {
	case audit.ActorUser, audit.ActorToken:
		if actor.UserID != "" {
			user = actor.UserID
		}
		return string(actor.Kind), user, string(actor.Channel())
	}
	return string(audit.ActorSystem), nil, string(audit.ViaSystem)
}

// purposeStateTx reads the account's default purpose (day_to_day while its type
// is not read yet) and the person's choice with its version, if any;
// [banking.ErrNotFound] when the account does not exist.
func purposeStateTx(ctx context.Context, tx *sql.Tx, id banking.AccountID) (provider banking.AccountPurpose, override banking.AccountPurpose, version int64, err error) {
	var def, ov sql.Null[string]
	var ver sql.Null[int64]
	err = tx.QueryRowContext(ctx, "SELECT a.default_purpose, k.purpose, k.version FROM bank_accounts a LEFT JOIN bank_account_purposes k ON k.account_id = a.id WHERE a.id = ?", id).Scan(&def, &ov, &ver)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", 0, notFound("account", id)
	}
	if err != nil {
		return "", "", 0, fmt.Errorf("bankfacts: read account %s purpose: %w", id, err)
	}
	provider = banking.AccountPurpose(def.V)
	if provider == "" {
		provider = banking.PurposeDayToDay
	}
	return provider, banking.AccountPurpose(ov.V), ver.V, nil
}

func (s *Store) purposeAudit(ctx context.Context, tx *sql.Tx, action audit.Action, actor audit.Actor, id banking.AccountID, purpose, previous, provider banking.AccountPurpose, at time.Time) error {
	if s.audit == nil {
		return errors.New("bankfacts: an account purpose change needs an audit writer (WithAudit)")
	}
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: action, Actor: actor, TargetType: "bank_account", TargetID: string(id), At: at,
		Details: map[string]string{"purpose": string(purpose), "previous": string(previous), "default_purpose": string(provider)}})
}

// SetAccountPurpose implements [banking.AccountPurposeStore].
func (s *Store) SetAccountPurpose(ctx context.Context, actor audit.Actor, id banking.AccountID, purpose banking.AccountPurpose, at time.Time, expected int64) error {
	return s.setAccountPurpose(ctx, actor, id, purpose, at, expected, 0)
}

// RestoreAccountPurpose implements [banking.AccountPurposeStore].
func (s *Store) RestoreAccountPurpose(ctx context.Context, actor audit.Actor, id banking.AccountID, purpose banking.AccountPurpose, at time.Time, removed int64) error {
	return s.setAccountPurpose(ctx, actor, id, purpose, at, 0, removed)
}

func (s *Store) setAccountPurpose(ctx context.Context, actor audit.Actor, id banking.AccountID, purpose banking.AccountPurpose, at time.Time, expected, removed int64) error {
	if !purpose.Valid() {
		return fmt.Errorf("bankfacts: invalid account purpose %q", purpose)
	}
	if err := requireTime("set", at); err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		provider, override, version, err := purposeStateTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if removed != 0 {
			if override != "" {
				return &resource.RemovalSupersededError{Current: version}
			}
			if err := store.CheckLastRemoval(ctx, tx, store.RemovedAccountPurpose, string(id), removed); err != nil {
				return err
			}
		}
		if version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: version}
		}
		previous := provider
		if override != "" {
			if override == purpose {
				return nil // the same purpose again: nothing changes
			}
			previous = override
		}
		by, user, via := purposeActor(actor)
		if _, err := tx.ExecContext(ctx, "INSERT INTO bank_account_purposes (account_id, purpose, set_by_kind, set_by_user, set_by_via, set_at) VALUES (?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (account_id) DO UPDATE SET purpose = excluded.purpose, set_by_kind = excluded.set_by_kind, set_by_user = excluded.set_by_user,"+
			" set_by_via = excluded.set_by_via, set_at = excluded.set_at, version = bank_account_purposes.version + 1", id, string(purpose), by, user, via, ts(at)); err != nil {
			return fmt.Errorf("bankfacts: set account purpose %s: %w", id, err)
		}
		return s.purposeAudit(ctx, tx, audit.BankAccountPurposeSet, actor, id, purpose, previous, provider, at)
	})
}

// ResetAccountPurpose implements [banking.AccountPurposeStore].
func (s *Store) ResetAccountPurpose(ctx context.Context, actor audit.Actor, id banking.AccountID, at time.Time, expected int64) error {
	if err := requireTime("reset", at); err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		provider, override, version, err := purposeStateTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if override == "" {
			return banking.ErrNoChoice
		}
		if version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: version}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM bank_account_purposes WHERE account_id = ?", id); err != nil {
			return fmt.Errorf("bankfacts: reset account purpose %s: %w", id, err)
		}
		return s.purposeAudit(ctx, tx, audit.BankAccountPurposeReset, actor, id, provider, override, provider, at)
	})
}

// PurposeSettings implements [banking.AccountPurposeStore]: every purpose in
// display order, with the person's setting or the purpose's default.
func (s *Store) PurposeSettings(ctx context.Context) ([]banking.PurposeSetting, error) {
	set := map[banking.AccountPurpose]banking.PurposeSetting{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT purpose, counts_toward_balance, set_at, version FROM account_purpose_settings")
		if err != nil {
			return fmt.Errorf("bankfacts: list purpose settings: %w", err)
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var p string
			var counts int
			var at store.Timestamp
			var version int64
			if err := rows.Scan(&p, &counts, &at, &version); err != nil {
				return fmt.Errorf("bankfacts: read purpose setting: %w", err)
			}
			set[banking.AccountPurpose(p)] = banking.PurposeSetting{Purpose: banking.AccountPurpose(p), CountsTowardBalance: counts == 1, SetAt: at.Time, Version: version}
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	var out []banking.PurposeSetting
	for _, p := range banking.AccountPurposes() {
		st, ok := set[p]
		if !ok {
			st = banking.PurposeSetting{Purpose: p, CountsTowardBalance: p.DefaultCountsTowardBalance(), Default: true}
		}
		out = append(out, st)
	}
	return out, nil
}

// purposeSettingTx reads a purpose's stored setting; version 0 when it has the default.
func purposeSettingTx(ctx context.Context, tx *sql.Tx, purpose banking.AccountPurpose) (counts bool, version int64, err error) {
	var cur int
	switch err := tx.QueryRowContext(ctx, "SELECT counts_toward_balance, version FROM account_purpose_settings WHERE purpose = ?", string(purpose)).Scan(&cur, &version); {
	case err == nil:
		return cur == 1, version, nil
	case errors.Is(err, sql.ErrNoRows):
		return false, 0, nil
	default:
		return false, 0, fmt.Errorf("bankfacts: read purpose setting %s: %w", purpose, err)
	}
}

// SetPurposeCounting implements [banking.AccountPurposeStore].
func (s *Store) SetPurposeCounting(ctx context.Context, actor audit.Actor, purpose banking.AccountPurpose, counts bool, at time.Time, expected int64) error {
	if !purpose.Valid() {
		return fmt.Errorf("bankfacts: invalid account purpose %q", purpose)
	}
	if counts && purpose.Owed() {
		return fmt.Errorf("bankfacts: %s accounts hold money owed and never count toward the balance", purpose)
	}
	if err := requireTime("set", at); err != nil {
		return err
	}
	if s.audit == nil {
		return errors.New("bankfacts: a purpose setting change needs an audit writer (WithAudit)")
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		prev, version, err := purposeSettingTx(ctx, tx, purpose)
		if err != nil {
			return err
		}
		if version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: version}
		}
		previous := "default"
		if version == 0 && counts == purpose.DefaultCountsTowardBalance() {
			return nil // the default value while the purpose has the default: nothing to store
		}
		if version != 0 {
			if prev == counts {
				return nil // the same value again: nothing changes
			}
			previous = fmt.Sprint(prev)
		}
		n := 0
		if counts {
			n = 1
		}
		by, user, via := purposeActor(actor)
		if _, err := tx.ExecContext(ctx, "INSERT INTO account_purpose_settings (purpose, counts_toward_balance, set_by_kind, set_by_user, set_by_via, set_at) VALUES (?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (purpose) DO UPDATE SET counts_toward_balance = excluded.counts_toward_balance, set_by_kind = excluded.set_by_kind,"+
			" set_by_user = excluded.set_by_user, set_by_via = excluded.set_by_via, set_at = excluded.set_at, version = account_purpose_settings.version + 1", string(purpose), n, by, user, via, ts(at)); err != nil {
			return fmt.Errorf("bankfacts: set purpose setting %s: %w", purpose, err)
		}
		return s.audit.WriteAudit(ctx, tx, audit.Event{Action: audit.AccountPurposeCountingSet, Actor: actor, TargetType: "account_purpose", TargetID: string(purpose), At: at,
			Details: map[string]string{"counts": fmt.Sprint(counts), "previous": previous}})
	})
}

// ResetPurposeCounting implements [banking.AccountPurposeStore].
func (s *Store) ResetPurposeCounting(ctx context.Context, actor audit.Actor, purpose banking.AccountPurpose, at time.Time, expected int64) error {
	if !purpose.Valid() {
		return fmt.Errorf("bankfacts: invalid account purpose %q", purpose)
	}
	if err := requireTime("reset", at); err != nil {
		return err
	}
	if s.audit == nil {
		return errors.New("bankfacts: a purpose setting change needs an audit writer (WithAudit)")
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		prev, version, err := purposeSettingTx(ctx, tx, purpose)
		if err != nil {
			return err
		}
		if version == 0 {
			return banking.ErrNoChoice
		}
		if version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: version}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM account_purpose_settings WHERE purpose = ?", string(purpose)); err != nil {
			return fmt.Errorf("bankfacts: reset purpose setting %s: %w", purpose, err)
		}
		return s.audit.WriteAudit(ctx, tx, audit.Event{Action: audit.AccountPurposeCountingReset, Actor: actor, TargetType: "account_purpose", TargetID: string(purpose), At: at,
			Details: map[string]string{"previous": fmt.Sprint(prev)}})
	})
}

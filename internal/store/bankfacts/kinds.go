package bankfacts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// The person's correction of an account's kind (task B8a) lives in
// bank_account_kinds, apart from the bank facts of bank_accounts: no import
// writes it, and it follows the account across a reconnect.

var _ banking.AccountKindStore = (*Store)(nil)

// attachKindOverrides fills in KindOverride of the connection's accounts.
func attachKindOverrides(ctx context.Context, tx *sql.Tx, id banking.ConnectionID, accounts []banking.StoredAccount) error {
	if len(accounts) == 0 {
		return nil
	}
	index := make(map[banking.AccountID]int, len(accounts))
	for i, a := range accounts {
		index[a.ID] = i
	}
	rows, err := tx.QueryContext(ctx, "SELECT account_id, kind, set_by_kind, set_by_user, set_by_via, set_at FROM bank_account_kinds"+
		" WHERE account_id IN (SELECT id FROM bank_accounts WHERE connection_id = ?)", id)
	if err != nil {
		return fmt.Errorf("bankfacts: list account kinds: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var aid, kind, by, via string
		var user sql.Null[string]
		var at store.Timestamp
		if err := rows.Scan(&aid, &kind, &by, &user, &via, &at); err != nil {
			return fmt.Errorf("bankfacts: read account kind: %w", err)
		}
		if i, ok := index[banking.AccountID(aid)]; ok {
			accounts[i].KindOverride = &banking.AccountKindOverride{Kind: banking.AccountKind(kind),
				SetBy: audit.Actor{Kind: audit.ActorKind(by), UserID: user.V, Via: audit.Via(via)}, SetAt: at.Time}
		}
	}
	return rows.Err()
}

func kindActor(actor audit.Actor) (kind string, user any, via string) {
	switch actor.Kind {
	case audit.ActorUser, audit.ActorToken:
		if actor.UserID != "" {
			user = actor.UserID
		}
		return string(actor.Kind), user, string(actor.Channel())
	}
	return string(audit.ActorSystem), nil, string(audit.ViaSystem)
}

// effectiveKindTx reads the account's provider kind and the person's
// correction, if any; [banking.ErrNotFound] when the account does not exist.
func effectiveKindTx(ctx context.Context, tx *sql.Tx, id banking.AccountID) (provider banking.AccountKind, override banking.AccountKind, err error) {
	var ov sql.Null[string]
	err = tx.QueryRowContext(ctx, "SELECT a.provider_kind, (SELECT k.kind FROM bank_account_kinds k WHERE k.account_id = a.id) FROM bank_accounts a WHERE a.id = ?", id).Scan(&provider, &ov)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", notFound("account", id)
	}
	if err != nil {
		return "", "", fmt.Errorf("bankfacts: read account %s kind: %w", id, err)
	}
	return provider, banking.AccountKind(ov.V), nil
}

func (s *Store) kindAudit(ctx context.Context, tx *sql.Tx, action audit.Action, actor audit.Actor, id banking.AccountID, kind, previous, provider banking.AccountKind, at time.Time) error {
	if s.audit == nil {
		return errors.New("bankfacts: an account kind change needs an audit writer (WithAudit)")
	}
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: action, Actor: actor, TargetType: "bank_account", TargetID: string(id), At: at,
		Details: map[string]string{"kind": string(kind), "previous": string(previous), "provider_kind": string(provider)}})
}

// SetAccountKind implements [banking.AccountKindStore].
func (s *Store) SetAccountKind(ctx context.Context, actor audit.Actor, id banking.AccountID, kind banking.AccountKind, at time.Time) error {
	if !kind.Valid() {
		return fmt.Errorf("bankfacts: invalid account kind %q", kind)
	}
	if err := requireTime("set", at); err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		provider, override, err := effectiveKindTx(ctx, tx, id)
		if err != nil {
			return err
		}
		previous := provider
		if override != "" {
			previous = override
		}
		by, user, via := kindActor(actor)
		if _, err := tx.ExecContext(ctx, "INSERT INTO bank_account_kinds (account_id, kind, set_by_kind, set_by_user, set_by_via, set_at) VALUES (?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (account_id) DO UPDATE SET kind = excluded.kind, set_by_kind = excluded.set_by_kind, set_by_user = excluded.set_by_user,"+
			" set_by_via = excluded.set_by_via, set_at = excluded.set_at", id, string(kind), by, user, via, ts(at)); err != nil {
			return fmt.Errorf("bankfacts: set account kind %s: %w", id, err)
		}
		return s.kindAudit(ctx, tx, audit.BankAccountKindSet, actor, id, kind, previous, provider, at)
	})
}

// ResetAccountKind implements [banking.AccountKindStore].
func (s *Store) ResetAccountKind(ctx context.Context, actor audit.Actor, id banking.AccountID, at time.Time) error {
	if err := requireTime("reset", at); err != nil {
		return err
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		provider, override, err := effectiveKindTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if override == "" {
			return nil
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM bank_account_kinds WHERE account_id = ?", id); err != nil {
			return fmt.Errorf("bankfacts: reset account kind %s: %w", id, err)
		}
		return s.kindAudit(ctx, tx, audit.BankAccountKindReset, actor, id, provider, override, provider, at)
	})
}

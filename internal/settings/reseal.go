package settings

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// ResealResult counts what a reseal did.
type ResealResult struct {
	// Resealed values opened with the old key-encryption key and are now
	// sealed with the configured one.
	Resealed int
	// Current values already opened with the configured key and were left
	// as they are.
	Current int
}

// UnopenableError refuses a reseal: the named secrets open with neither the
// old nor the configured key-encryption key. It names owners and secret
// names, never a value.
type UnopenableError struct{ Secrets []reg.SecretRef }

func (e *UnopenableError) Error() string {
	refs := make([]string, len(e.Secrets))
	for i, r := range e.Secrets {
		refs[i] = r.String()
	}
	return "settings: nothing was resealed: these integration secrets open with neither the old nor the configured key-encryption key: " + strings.Join(refs, ", ")
}

// Reseal seals every integration secret again with newKEK, the configured
// key-encryption key, after a key change (ADR-0066 point 12; the host command
// "ledger settings reseal"). It runs in one transaction: a value that already
// opens with newKEK is left as it is (so running it again is safe), a value
// that opens with oldKEK is sealed again with newKEK, and if any value opens
// with neither, nothing changes and the result is an *UnopenableError. A
// reseal that changed anything is audited integration_secret.resealed with
// the count, as the system; owners' versions stay, because no secret changed.
// TOTP secrets are not covered (ADR-0030).
func Reseal(ctx context.Context, st reg.SecretStore, oldKEK, newKEK string) (ResealResult, error) {
	if oldKEK == "" || newKEK == "" {
		return ResealResult{}, errors.New("settings: a reseal needs the old and the configured key-encryption key")
	}
	type key struct{ kek, ownerType string }
	sealers := map[key]auth.Sealer{}
	sealer := func(kek, ownerType string) (auth.Sealer, error) {
		k := key{kek, ownerType}
		if sl, ok := sealers[k]; ok {
			return sl, nil
		}
		sl, err := auth.NewKEKSealer(kek, reg.SecretPurpose(ownerType))
		if err == nil {
			sealers[k] = sl
		}
		return sl, err
	}
	var res ResealResult
	err := st.Reseal(ctx, func(rows []reg.SealedRow) ([]reg.SealedRow, *audit.Event, error) {
		res = ResealResult{}
		var updates []reg.SealedRow
		var bad []reg.SecretRef
		for _, r := range rows {
			cur, err := sealer(newKEK, r.OwnerType)
			if err != nil {
				return nil, nil, err
			}
			if _, err := cur.Open(r.Sealed, r.AAD()); err == nil {
				res.Current++
				continue
			}
			old, err := sealer(oldKEK, r.OwnerType)
			if err != nil {
				return nil, nil, err
			}
			pt, err := old.Open(r.Sealed, r.AAD())
			if err != nil {
				bad = append(bad, r.SecretRef)
				continue
			}
			sealed, err := cur.Seal(pt, r.AAD())
			clear(pt)
			if err != nil {
				return nil, nil, err
			}
			updates = append(updates, reg.SealedRow{SecretRef: r.SecretRef, Sealed: sealed})
		}
		if len(bad) > 0 {
			return nil, nil, &UnopenableError{Secrets: bad}
		}
		res.Resealed = len(updates)
		if len(updates) == 0 {
			return nil, nil, nil
		}
		return updates, &audit.Event{Action: reg.ActionSecretResealed, Actor: audit.System,
			Details: map[string]string{"count": strconv.Itoa(len(updates))}}, nil
	})
	if err != nil {
		return ResealResult{}, err
	}
	return res, nil
}

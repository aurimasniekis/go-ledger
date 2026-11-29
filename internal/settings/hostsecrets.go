package settings

import (
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// openStored opens the stored integration secrets of rows with the
// configuration's key-encryption key, without a service: the host commands
// and "ledger config check" judge a stored layer this way. A value that does
// not open (or no key) is unreadable. Values stay in this package.
func openStored(base *config.Result, rows []reg.Stored) map[string]secretState {
	out := map[string]secretState{}
	kek := base.Config.KEK.Value
	sealers := map[string]auth.Sealer{}
	for _, r := range rows {
		g, ok := reg.Lookup(r.Name)
		if !ok {
			continue
		}
		for _, name := range sortedNames(r.Secrets) {
			m, ok := g.Member(name)
			if !ok || !m.Secret {
				continue
			}
			ref := g.SecretRef(name)
			ss := secretState{setAt: r.Secrets[name].SetAt, unreadable: true}
			sl, ok := sealers[ref.OwnerType]
			if !ok && kek != "" {
				if sl2, err := auth.NewKEKSealer(kek, reg.SecretPurpose(ref.OwnerType)); err == nil {
					sealers[ref.OwnerType], sl, ok = sl2, sl2, true
				}
			}
			if ok {
				if pt, err := sl.Open(r.Secrets[name].Sealed, ref.AAD()); err == nil {
					ss.value, ss.unreadable = string(pt), false
				}
			}
			out[m.Key] = ss
		}
	}
	return out
}

// StoredSecretInfo says, by configuration key, what may be said about each
// integration secret of rows without opening a service: whether it is set,
// where it comes from and whether the stored value fails to open with the
// configured key (ADR-0066 points 9 and 12). Never a value.
func StoredSecretInfo(base *config.Result, rows []reg.Stored) map[string]SecretInfo {
	snap := &Snapshot{sources: base.Sources, secrets: openStored(base, rows)}
	out := map[string]SecretInfo{}
	for _, g := range reg.Groups() {
		for _, m := range g.Members {
			if !m.Secret {
				continue
			}
			if info := snap.SecretInfo(m.Key); info.Set {
				out[m.Key] = info
			}
		}
	}
	return out
}

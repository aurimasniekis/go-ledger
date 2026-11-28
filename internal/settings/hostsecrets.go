package settings

import (
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// StoredSecretInfo says, by configuration key, what may be said about each
// stored integration secret of rows without opening a service: whether it is
// set, where it comes from and whether the stored value fails to open with
// kek (ADR-0066 points 9 and 12). The host commands use it ("ledger settings
// show") on a layer that may be invalid. Never a value.
func StoredSecretInfo(base *config.Result, rows []reg.Stored, kek string) map[string]SecretInfo {
	out := map[string]SecretInfo{}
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
			if config.Pinned(base.Sources[m.Key]) {
				continue // reported from the pin below
			}
			ref := g.SecretRef(name)
			info := SecretInfo{Set: true, SetAt: r.Secrets[name].SetAt, Source: config.LayerAPI, Unreadable: true}
			sl, ok := sealers[ref.OwnerType]
			if !ok && kek != "" {
				if sl, err := auth.NewKEKSealer(kek, reg.SecretPurpose(ref.OwnerType)); err == nil {
					sealers[ref.OwnerType] = sl
				}
				sl, ok = sealers[ref.OwnerType]
			}
			if ok {
				if _, err := sl.Open(r.Secrets[name].Sealed, ref.AAD()); err == nil {
					info.Unreadable = false
				}
			}
			out[m.Key] = info
		}
	}
	for _, g := range reg.Groups() {
		for _, m := range g.Members {
			if m.Secret && config.Pinned(base.Sources[m.Key]) {
				out[m.Key] = SecretInfo{Set: true, Source: config.Layer(base.Sources[m.Key])}
			}
		}
	}
	return out
}

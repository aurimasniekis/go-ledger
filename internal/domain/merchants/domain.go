package merchants

import (
	"net/netip"
	"regexp"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// MaxDomain is the longest website name.
const MaxDomain = 253

var hostName = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$`)

// NormalizeDomain reads a website as a person types or pastes it and returns
// its plain host name: "https://www.Shop.example/offers" is "shop.example".
// What is not a host name comes back as it is, for [CheckDomain] to refuse.
func NormalizeDomain(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	for _, scheme := range []string{"https://", "http://"} {
		s = strings.TrimPrefix(s, scheme)
	}
	if i := strings.IndexAny(s, "/?#"); i >= 0 {
		s = s[:i]
	}
	s = strings.TrimSuffix(s, ".")
	if short := strings.TrimPrefix(s, "www."); strings.Contains(short, ".") {
		s = short
	}
	return s
}

// CheckDomain reports a field error for a website that is not a public host
// name, or nil. A port, an address or a user name is not one: the name is sent
// to the logo service (ADR-0121), so nothing else may be in it.
func CheckDomain(domain string) []commitments.FieldError {
	if _, err := netip.ParseAddr(domain); err != nil && len(domain) >= 4 && len(domain) <= MaxDomain && hostName.MatchString(domain) {
		return nil
	}
	return []commitments.FieldError{{Field: "domain", Message: "domain must be a website's name such as shop.example"}}
}

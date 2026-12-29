package assistant

import (
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
)

// Limits on what the assistant may write.
const (
	maxTitle    = 80
	maxBranch   = 80
	maxMerchant = 80
	maxLabel    = 40
	maxLabels   = 5
	maxWebsite  = 253
)

// plainText returns s ready to store, or why it cannot be: one line of visible
// text of at most n characters.
func plainText(s string, n int) (string, string) {
	if !utf8.ValidString(s) {
		return "", "is not valid text"
	}
	for _, r := range s {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Co, r) {
			return "", "has characters that cannot be shown"
		}
	}
	s = strings.Join(strings.Fields(norm.NFC.String(s)), " ")
	switch {
	case s == "":
		return "", "is empty"
	case utf8.RuneCountInString(s) > n:
		return "", "is too long"
	}
	return s, ""
}

// address matches what would read as a link or an e-mail address.
var address = regexp.MustCompile(`(?i)://|www\.|@|\b[a-z0-9-]+\.(?:[a-z]{2,24})/`)

func hasReference(s string) bool {
	return longNumber.MatchString(s) || grouped.MatchString(s) ||
		strings.Contains(s, cutAccount) || strings.Contains(s, cutNumber) || address.MatchString(s)
}

// checkTitle checks a title or branch: it is a name, not a reference.
func checkTitle(s string, n int) (string, string) {
	s, why := plainText(s, n)
	if why == "" && hasReference(s) {
		return "", "holds a reference number or an address; give the readable name only"
	}
	return s, why
}

// checkLabel checks the name of a new label.
func checkLabel(s string) (string, string) {
	s, why := plainText(s, maxLabel)
	if why == "" && (hasReference(s) || strings.ContainsAny(s, "/\\<>{}")) {
		return "", "must be a short plain word, without numbers of a payment or addresses"
	}
	return s, why
}

// minSpelling is the shortest spelling: shorter words are in too many texts.
const minSpelling = 4

// checkSpelling checks another way a text writes a shop. It must stand in the
// text as whole words, so the assistant cannot make one up. The desk checks
// that no other shop's payments have it.
func checkSpelling(s, text string) (string, string) {
	s, why := checkTitle(s, maxMerchant)
	switch {
	case why != "":
		return "", why
	case utf8.RuneCountInString(s) < minSpelling || !strings.ContainsFunc(s, unicode.IsLetter):
		return "", "is too short to tell the shop by"
	case !sorting.ContainsWords(text, s):
		return "", "is not in the text of this transaction"
	}
	return s, ""
}

var hostLabel = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

// checkWebsite checks a merchant's website: a plain public host name, without
// scheme, port or path.
func checkWebsite(s string) (string, string) {
	const why = "must be a plain host name such as example.com"
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "" || len(s) > maxWebsite {
		return "", why
	}
	if _, err := netip.ParseAddr(s); err == nil {
		return "", why
	}
	parts := strings.Split(s, ".")
	if len(parts) < 2 {
		return "", why
	}
	for _, p := range parts {
		if !hostLabel.MatchString(p) {
			return "", why
		}
	}
	top := parts[len(parts)-1]
	if len(top) < 2 || strings.Trim(top, "0123456789") == "" ||
		slices.Contains([]string{"local", "localhost", "internal", "lan", "home", "test", "invalid", "arpa", "onion"}, top) {
		return "", why
	}
	return s, ""
}

// sameText compares two values the way a person would.
func sameText(a, b string) bool {
	f := func(s string) string { return strings.Join(strings.Fields(norm.NFC.String(s)), " ") }
	return strings.EqualFold(f(a), f(b))
}

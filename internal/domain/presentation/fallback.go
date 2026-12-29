package presentation

import (
	"regexp"
	"strings"
	"unicode"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// The parts of a bank's line that say nothing about the payment. Each is a
// fixed form: anything else stays, because reading free text is the
// assistant's work (ADR-0121, ADR-0122).
const amountPattern = `[-+]?\d{1,3}(?:[ \x{a0}\x{202f},.']?\d{3})*(?:[.,]\d{1,2})?`

var (
	// "CARD-000111", "FEE-CARD-000111": a reference in front or on its own.
	reference = regexp.MustCompile(`(?:^|\s)[A-Z]{2,}(?:-[A-Z]{2,})*-\d{3,}\b`)
	// "12.34 EUR", "EUR 12.34", "€12.34", with the "of" or "for" before it.
	amountText = regexp.MustCompile(`(?i:\b(?:of|for)\s+)?(?:\b[A-Z]{3}\s?` + amountPattern + `\b|[€$£]\s?` + amountPattern + `\b|\b` + amountPattern + `\s?(?:[A-Z]{3}\b|[€$£]))`)
	// "Card transaction issued by", "POS purchase at".
	cardWords = regexp.MustCompile(`(?i)^(?:(?:contactless|pos|debit|credit|visa|mastercard)\s+)*(?:card\s+)?(?:transaction|payment|purchase)\s+(?:issued\s+by|at|to|by)\s+`)
	cardStart = regexp.MustCompile(`(?i)^(?:card|pos|contactless)\b`)
)

// Fallback is the title of a transaction nothing readable is stored for: the
// counterparty if the bank named one, else the bank's text without its fixed
// card words, reference and amount. It is made on read and never stored.
// Empty when the bank gave no text at all.
func Fallback(t banking.Transaction) string {
	if name := NormalizeValue(t.Counterparty); name != "" {
		return shorten(name)
	}
	text := NormalizeValue(t.Description)
	out := reference.ReplaceAllString(text, " ")
	out = NormalizeValue(amountText.ReplaceAllString(out, " "))
	if cardStart.MatchString(out) || cardStart.MatchString(text) {
		out = cardWords.ReplaceAllString(out, "")
	}
	out = strings.TrimFunc(NormalizeValue(out), func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune(":;,-–|/", r) })
	// "Charges for:" with the reference gone.
	for _, dangling := range []string{" for", " of"} {
		out = strings.TrimSuffix(out, dangling)
	}
	if strings.IndexFunc(out, unicode.IsLetter) < 0 {
		// Only a number was left. The amount is not a title either.
		out = strings.TrimSpace(amountText.ReplaceAllString(text, " "))
	}
	return shorten(NormalizeValue(out))
}

func shorten(s string) string {
	if r := []rune(s); len(r) > MaxValue {
		return strings.TrimSpace(string(r[:MaxValue-1])) + "…"
	}
	return s
}

package assistant

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// What replaces a number that is cut out of a text before it is sent.
const (
	cutAccount = "[account]"
	cutNumber  = "[number"
)

// maxText is how much of one bank text is sent, in characters.
const maxText = 500

var (
	// iban matches an IBAN written together or in groups, in any case: after
	// the check digits one group may be letters only (the bank), the others
	// hold a digit, so the words after the number are not part of it. The match
	// is checked by isIBAN, because words can look like one.
	iban = regexp.MustCompile(`(?i)\b[a-z]{2}[0-9]{2}(?: ?[a-z]{4})?(?: ?[a-z0-9]{0,3}[0-9][a-z0-9]{0,3}){2,9}\b`)
	// grouped matches card and account numbers written in groups of digits.
	grouped = regexp.MustCompile(`[0-9]{3,4}(?:[ -][0-9]{3,4}){2,}`)
	// longNumber matches a run of six or more digits of any script.
	longNumber = regexp.MustCompile(`\p{Nd}{6,}`)
)

// CleanText prepares a bank text for sending: IBANs and runs of six or more
// digits are cut out, control and invisible characters become spaces, white
// space is collapsed and the length is limited (ADR-0122, point 22).
func CleanText(s string) string {
	return cleanText(s, func(string) string { return cutNumber + "]" })
}

// cleanText is CleanText with a name for each number that is cut out.
func cleanText(s string, number func(digits string) string) string {
	s = strings.Map(func(r rune) rune {
		if r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.IsSpace(r) {
			return ' '
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	s = iban.ReplaceAllStringFunc(s, func(m string) string {
		if !isIBAN(m) {
			return m
		}
		return cutAccount
	})
	name := func(m string) string {
		return number(strings.Map(func(r rune) rune {
			if r == ' ' || r == '-' {
				return -1
			}
			return r
		}, m))
	}
	s = grouped.ReplaceAllStringFunc(s, name)
	s = longNumber.ReplaceAllStringFunc(s, name)
	return cut(s, maxText)
}

// bankText cleans a bank's text and gives equal numbers of the session the same
// name, such as "[number 2]": a fee often holds the number of its payment, and
// that they are equal is all the assistant needs to know.
func (s *session) bankText(text string) string {
	return cleanText(text, func(digits string) string { return "[" + s.numbers.ref(digits) + "]" })
}

// isIBAN tells an account number from words that happen to have its shape: it
// has at least eight digits. It does not check the checksum, because a
// mistyped or masked account number must not be sent either.
func isIBAN(s string) bool {
	digits := 0
	for _, r := range s {
		if r >= '0' && r <= '9' {
			digits++
		}
	}
	return digits >= 8
}

// cut limits s to n characters.
func cut(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

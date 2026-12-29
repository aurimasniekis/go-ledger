package sorting

import (
	"errors"
	"fmt"
	"time"
)

// Reason says why the assistant reads or why it does not. The values are
// public. A limit, a refusal and an outage have a code of the assistant's own.
type Reason string

// Reasons.
const (
	ReasonReady          Reason = "ready"
	ReasonOff            Reason = "off"
	ReasonNoCredential   Reason = "no_credential"
	ReasonKeyUnreadable  Reason = "key_unreadable"
	ReasonNoConsent      Reason = "no_consent"
	ReasonConsentChanged Reason = "consent_changed"
	ReasonUnknown        Reason = "unknown"
)

// NotReadyError says why the assistant cannot start.
type NotReadyError struct{ Reason Reason }

func (e *NotReadyError) Error() string { return "the assistant cannot start: " + string(e.Reason) }

var (
	// ErrNothing means that a run would have nothing to do.
	ErrNothing = errors.New("there is nothing to sort")
	// ErrListChanged means that a person agreed to a list that is not the one
	// in force.
	ErrListChanged = errors.New("what is sent has changed: read the list again")
)

// Dollars writes millionths of a US dollar as a decimal, with cents at least.
func Dollars(micro int64) string {
	s := fmt.Sprintf("%d.%06d", micro/1_000_000, micro%1_000_000)
	for len(s) > 0 && s[len(s)-1] == '0' && s[len(s)-3] != '.' {
		s = s[:len(s)-1]
	}
	return s
}

// Count is what a run would handle.
type Count struct {
	Transactions int
	// Today is how many of them the assistant's daily limit leaves for today.
	Today int
}

// Remembered is what Ledger made of a person's choice: a rule it made, or
// rules it offers.
type Remembered struct {
	Rule   *Rule
	Lesson *Lesson
}

// Sent is one thing that the assistant sends out of Ledger.
type Sent struct {
	// ID is stored in the consent, so it never changes its meaning.
	ID string
	// ByProgram marks what Claude Code adds by itself.
	ByProgram bool
}

// AssistantState is what the Assistant page shows. It holds no secret.
type AssistantState struct {
	Enabled bool
	Reason  Reason
	// Until is when a rate limit or an outage is over.
	Until *time.Time
	Model string
	// Credential is the kind in use: api_key or oauth_token. KeySet and
	// TokenSet say which ones exist.
	Credential       string
	KeySet, TokenSet bool
	// AfterRefresh is false when only a person starts the assistant.
	AfterRefresh  bool
	SkipTransfers bool
	// ProgramVersion is the version on the disk, empty before it was fetched.
	// OwnProgram means that the deployment names a program instead.
	ProgramVersion       string
	Fetching, OwnProgram bool
	Consent              *Consent
	// Sends is the list in force; TextVersion the words around it.
	Sends       []Sent
	TextVersion int
	Waiting     Waiting
	Usage       Usage
	// DailyLimit and MonthlyLimitMicro are the limits of the usage.
	DailyLimit        int
	MonthlyLimitMicro int64
}

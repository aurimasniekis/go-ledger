package decisions

import (
	"fmt"
	"math/big"
	"regexp"
)

// DefaultAutoApplyFloor is the auto-apply minimum confidence of a task that
// does not set one (decision C-AA, option B).
const DefaultAutoApplyFloor = "0.90"

// floorPattern is a decimal in (0, 1] with at most six decimals, the precision
// a model confidence has. The comparison is exact (math/big), never a float.
var floorPattern = regexp.MustCompile(`^(0\.[0-9]{1,6}|1(\.0{1,6})?)$`)

// ParseFloor validates an auto-apply minimum confidence and returns its exact
// value. The empty string is not valid here: callers apply
// [DefaultAutoApplyFloor] first (see [EffectiveFloor]).
func ParseFloor(s string) (*big.Rat, error) {
	if !floorPattern.MatchString(s) {
		return nil, fmt.Errorf("auto-apply minimum confidence must be a decimal above 0 and at most 1 with up to 6 decimals, such as 0.90")
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() <= 0 {
		return nil, fmt.Errorf("auto-apply minimum confidence must be above 0 and at most 1")
	}
	return r, nil
}

// EffectiveFloor returns the floor to use for a configured value: the default
// when it is empty. Anything else is returned as written, so surrounding
// space is refused by [ParseFloor] like any other malformed value.
func EffectiveFloor(s string) string {
	if s == "" {
		return DefaultAutoApplyFloor
	}
	return s
}

// confidenceMeets reports whether a model confidence (a validated decimal
// text) is at least the floor, exactly. An unparsable value never meets it.
func confidenceMeets(confidence, floor string) bool {
	c, ok := new(big.Rat).SetString(confidence)
	f, err := ParseFloor(floor)
	if !ok || err != nil {
		return false
	}
	return c.Cmp(f) >= 0
}

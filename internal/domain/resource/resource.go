// Package resource holds the identity and concurrency vocabulary shared by
// every configurable object: ULID identifiers, the not-found error and the
// version-conflict error that optimistic concurrency produces (ADR-0011).
//
// The store returns these errors and the HTTP layer maps them to responses,
// so neither depends on the other.
package resource

import (
	"crypto/rand"
	"errors"
	"fmt"
	"sync"
	"time"
)

const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// IDLength is the length of an identifier: a ULID in Crockford base32.
const IDLength = 26

// NewID returns a new identifier: a ULID (48 bits of millisecond time, then
// 80 bits of entropy) as 26 upper-case Crockford base32 characters.
// Identifiers are monotonic within the process, as the ULID specification's
// monotonic mode describes: within one millisecond the entropy is not fresh
// but the previous identifier's plus one, so the next identifier is
// predictable from a neighbour. Identifiers must never be used as secrets or
// capabilities. Listings ordered by ID are creation-ordered within one
// process; across processes, order is only to the millisecond.
func NewID() string { return mono.next(time.Now().UnixMilli()) }

// generator is the state of the monotonic generator behind [NewID]; entropy
// fills the 80 bits and is replaceable in tests.
type generator struct {
	mu      sync.Mutex
	started bool
	ms      uint64
	entropy [10]byte
	fill    func([]byte)
}

var mono = &generator{fill: func(b []byte) { _, _ = rand.Read(b) }} // never fails since Go 1.24

// next returns the identifier for a clock reading of nowMS milliseconds.
func (g *generator) next(nowMS int64) string {
	g.mu.Lock()
	defer g.mu.Unlock()
	ms := uint64(nowMS)
	if g.started && ms <= g.ms {
		ms = g.ms // also covers a clock that stepped back
		if !increment(&g.entropy) {
			ms++ // 80 bits exhausted within one millisecond: borrow the next
			g.fill(g.entropy[:])
		}
	} else {
		g.fill(g.entropy[:])
	}
	g.ms, g.started = ms, true
	return encode(ms, g.entropy)
}

// increment adds one to the big-endian number e and reports false on overflow.
func increment(e *[10]byte) bool {
	for i := len(e) - 1; i >= 0; i-- {
		e[i]++
		if e[i] != 0 {
			return true
		}
	}
	return false
}

// NewIDAt returns a new identifier whose time part is t, with a random
// remainder. Tests use it to make ordered identifiers.
func NewIDAt(t time.Time) string {
	var e [10]byte
	_, _ = rand.Read(e[:]) // never fails since Go 1.24
	return encode(uint64(t.UnixMilli()), e)
}

func encode(ms uint64, entropy [10]byte) string {
	var b [16]byte
	for i := 5; i >= 0; i-- {
		b[i] = byte(ms)
		ms >>= 8
	}
	copy(b[6:], entropy[:])
	var out [IDLength]byte
	var acc uint32
	bits, n := 2, 0 // 128 bits are written as 130, so two leading zero bits
	for _, x := range b {
		acc = acc<<8 | uint32(x)
		bits += 8
		for bits >= 5 {
			out[n] = crockford[(acc>>(bits-5))&31]
			n++
			bits -= 5
		}
		acc &= 1<<bits - 1
	}
	return string(out[:])
}

// ValidID reports whether s is an identifier in its canonical form: 26
// upper-case Crockford base32 characters whose first is 0-7 (a ULID never
// exceeds 128 bits). Lower case and the ambiguous letters I, L, O and U are
// refused, so one identifier has exactly one spelling.
func ValidID(s string) bool {
	if len(s) != IDLength || s[0] > '7' {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= '0' && c <= '9':
		case c >= 'A' && c <= 'Z' && c != 'I' && c != 'L' && c != 'O' && c != 'U':
		default:
			return false
		}
	}
	return true
}

// ErrNotFound means the object does not exist (or is not visible to the
// caller). The HTTP layer answers it with 404.
var ErrNotFound = errors.New("not found")

// RemovalSupersededError means a write that undoes a removal named one that is
// no longer the last thing that happened to the record: it was made again, or
// made and removed again. Nothing was changed. The HTTP layer answers it with
// 409.
type RemovalSupersededError struct {
	// Current is the version of the record that exists now, 0 when none does.
	Current int64
}

func (e *RemovalSupersededError) Error() string {
	return "the removal to be undone is no longer the last change"
}

// VersionConflictError means a write named a version that is no longer the
// object's current version: someone else changed it first. The HTTP layer
// answers it with 409 and reconciliation details.
type VersionConflictError struct {
	// Expected is the version the write was based on.
	Expected int64
	// Current is the version the object has now.
	Current int64
}

func (e *VersionConflictError) Error() string {
	return fmt.Sprintf("version conflict: the write expected version %d, the current version is %d", e.Expected, e.Current)
}

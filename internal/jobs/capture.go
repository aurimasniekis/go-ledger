package jobs

import (
	"context"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/redact"
)

const (
	maxLines   = 500
	maxMessage = 500
	maxAttrs   = 20
)

var (
	idPattern = regexp.MustCompile(`^[0-9A-HJKMNP-TV-Z]{26}$`)
	// textKeys are the attributes whose value is stored when it is a code.
	textKeys = map[string]bool{"code": true, "error_code": true, "outcome": true, "state": true, "trigger": true, "reason": true, "kind": true, "provider": true}
	// amountKeys name numbers that could be money.
	amountKeys = []string{"amount", "balance", "minor", "price"}
)

// lines collects the log lines of one run. Only counts, codes and Ledger ids
// are kept from the attributes: everything else a caller passes, such as an
// error's text, goes to the process log only.
type lines struct {
	now func() time.Time

	mu      sync.Mutex
	list    []Line
	dropped int
}

func (l *lines) add(level slog.Level, message string, attrs []slog.Attr) {
	kept := map[string]any{}
	for _, a := range attrs {
		if len(kept) == maxAttrs {
			break
		}
		if v, ok := storable(a.Key, a.Value.Resolve()); ok {
			kept[a.Key] = v
		}
	}
	message = redact.Default().Text(message)
	if utf8.RuneCountInString(message) > maxMessage {
		message = string([]rune(message)[:maxMessage])
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.list) >= maxLines {
		l.dropped++
		return
	}
	l.list = append(l.list, Line{Seq: len(l.list) + 1, Level: levelName(level), Message: message, Attrs: kept, At: l.now().UTC()})
}

// take returns the lines; the last one says how many did not fit.
func (l *lines) take() []Line {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := append([]Line(nil), l.list...)
	if l.dropped > 0 {
		last := &out[len(out)-1]
		last.Level, last.Message, last.Attrs = "warn", "The log is full: the lines after this one are not kept", map[string]any{"dropped": l.dropped + 1}
	}
	return out
}

func levelName(l slog.Level) string {
	switch {
	case l >= slog.LevelError:
		return "error"
	case l >= slog.LevelWarn:
		return "warn"
	case l >= slog.LevelInfo:
		return "info"
	}
	return "debug"
}

func storable(key string, v slog.Value) (any, bool) {
	if redact.SensitiveKey(key) {
		return nil, false
	}
	for _, f := range amountKeys {
		if strings.Contains(key, f) {
			return nil, false
		}
	}
	switch v.Kind() {
	case slog.KindInt64:
		return v.Int64(), true
	case slog.KindUint64:
		return v.Uint64(), true
	case slog.KindBool:
		return v.Bool(), true
	case slog.KindDuration:
		return v.Duration().String(), true
	case slog.KindString:
		s := v.String()
		if (key == "id" || strings.HasSuffix(key, "_id")) && idPattern.MatchString(s) {
			return s, true
		}
		if textKeys[key] && codePattern.MatchString(s) {
			return s, true
		}
	}
	return nil, false
}

// captureHandler hands each record to the process log and keeps a line of it.
type captureHandler struct {
	next  slog.Handler
	lines *lines
	attrs []slog.Attr
}

func (h captureHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return level >= slog.LevelInfo || h.next.Enabled(ctx, level)
}

func (h captureHandler) Handle(ctx context.Context, rec slog.Record) error {
	attrs := append([]slog.Attr(nil), h.attrs...)
	rec.Attrs(func(a slog.Attr) bool { attrs = append(attrs, a); return true })
	h.lines.add(rec.Level, rec.Message, attrs)
	if !h.next.Enabled(ctx, rec.Level) {
		return nil
	}
	return h.next.Handle(ctx, rec)
}

func (h captureHandler) WithAttrs(a []slog.Attr) slog.Handler {
	return captureHandler{h.next.WithAttrs(a), h.lines, append(append([]slog.Attr(nil), h.attrs...), a...)}
}

func (h captureHandler) WithGroup(name string) slog.Handler {
	return captureHandler{h.next.WithGroup(name), h.lines, h.attrs}
}

package rules

import (
	"errors"
	"strings"
	"testing"
)

func sample() Input {
	return Input{
		Tx:  TransactionInput{Amount: "12.30", Currency: "EUR", Date: "2026-11-03", Status: "booked", Description: "NETFLIX.COM 123", Counterparty: "Netflix"},
		Occ: OccurrenceInput{Commitment: "Netflix", Amount: "12.30", Currency: "EUR", DueDate: "2026-11-01"},
	}
}

func TestCompileAndMatch(t *testing.T) {
	cases := []struct {
		name string
		src  string
		want bool
	}{
		{"text", "lowercase(tx.description) contains 'netflix'", true},
		{"no text", "lowercase(tx.description) contains 'spotify'", false},
		{"exact decimal", "decimal_cmp(tx.amount, occ.amount) == 0", true},
		{"decimal scale", "decimal_cmp('12.3', tx.amount) == 0", true},
		{"decimal order", "decimal_cmp(tx.amount, '12.31') < 0", true},
		{"days", "days_between(occ.due_date, tx.date) <= 3", true},
		{"currency and counterparty", "tx.currency == occ.currency and tx.counterparty startsWith 'Net'", true},
		{"in list", "tx.status in ['booked', 'pending']", true},
		{"not in list", "tx.status not in ['pending']", true},
		{"matches literal", "tx.description matches '^NETFLIX[.]COM [0-9]+$'", true},
		{"conditional", "tx.status == 'booked' ? true : false", true},
		{"negation", "not (tx.currency == 'USD')", true},
		{"planned date empty", "occ.planned_date == ''", true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p, err := Compile(c.src)
			if err != nil {
				t.Fatalf("Compile: %v", err)
			}
			got, err := p.Match(sample())
			if err != nil || got != c.want {
				t.Fatalf("Match = %v, %v; want %v", got, err, c.want)
			}
		})
	}
}

func TestCompileRefuses(t *testing.T) {
	cases := []struct {
		name, src, want string
		line, col       int
	}{
		{"empty", "  ", "expression is required", 0, 0},
		{"not boolean", "tx.amount", "", 0, 0},
		{"float literal", "decimal_cmp(tx.amount, '1') == 0 and 1.5 > 1", "floating-point", 1, 38},
		{"unknown variable", "foo == 1", "unknown variable foo", 1, 1},
		{"env", "$env == nil", "", 0, 0},
		{"unknown member", "tx.nothing == 'x'", "", 0, 0},
		{"builtin", "len(tx.description) > 3", "function len is not allowed", 1, 1},
		{"loop builtin", "all([1], # > 0)", "", 0, 0},
		{"closure", "filter(['a'], # == 'a') == nil", "", 0, 0},
		{"unknown function", "upper(tx.description) == 'X'", "function upper is not allowed", 1, 1},
		{"range", "1 in 1..5", "operator .. is not allowed", 1, 7},
		{"division", "1 / 2 == 0", "operator / is not allowed", 1, 3},
		{"power", "2 ** 3 == 8", "operator ** is not allowed", 1, 3},
		{"nil", "tx.status == nil", "nil is not allowed", 1, 14},
		{"map", "tx.status in {'a': 1}", "", 0, 0},
		{"slice", "tx.status[0:1] == 'b'", "", 0, 0},
		{"let", "let x = 1; x == 1", "", 0, 0},
		{"pattern not literal", "tx.description matches tx.counterparty", "matches needs a literal pattern", 1, 16},
		{"bad pattern", "tx.description matches '('", "", 0, 0},
		{"syntax", "tx.status ==", "", 1, 0},
		{"second line", "tx.status == 'booked' and\n unknown == 1", "unknown variable unknown", 2, 2},
		{"too long", strings.Repeat("true and ", 200) + "true", "at most", 0, 0},
		{"too many nodes", strings.Repeat("true and ", 120) + "true", "", 0, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Compile(c.src)
			var ce *CompileError
			if !errors.As(err, &ce) {
				t.Fatalf("Compile(%q) = %v, want a CompileError", c.src, err)
			}
			if c.want != "" && !strings.Contains(ce.Message, c.want) {
				t.Errorf("message = %q, want it to contain %q", ce.Message, c.want)
			}
			if c.line != 0 && (ce.Line != c.line || (c.col != 0 && ce.Column != c.col)) {
				t.Errorf("position = %d:%d, want %d:%d (%q)", ce.Line, ce.Column, c.line, c.col, ce.Message)
			}
		})
	}
}

func TestCompileErrorNeverEchoesData(t *testing.T) {
	p, err := Compile("decimal_cmp(tx.description, tx.amount) == 0")
	if err != nil {
		t.Fatal(err)
	}
	in := sample()
	in.Tx.Description = "SECRET-IBAN-LT123"
	_, err = p.Match(in)
	if err == nil {
		t.Fatal("want an evaluation error for a description that is not a decimal")
	}
	if strings.Contains(err.Error(), "SECRET") {
		t.Fatalf("evaluation error echoes bank text: %v", err)
	}
}

func TestMatchBoundsText(t *testing.T) {
	p, err := Compile("tx.description contains 'tail'")
	if err != nil {
		t.Fatal(err)
	}
	in := sample()
	in.Tx.Description = strings.Repeat("x", MaxText) + "tail"
	if got, err := p.Match(in); err != nil || got {
		t.Fatalf("a text longer than MaxText is cut: got %v, %v", got, err)
	}
}

func TestFieldsValidate(t *testing.T) {
	ok := Fields{Name: " Netflix  rule ", Expression: " tx.currency == 'EUR' ", Enabled: true}.Normalized()
	if ok.Name != "Netflix rule" || ok.Purpose != PurposeMatching {
		t.Fatalf("Normalized = %+v", ok)
	}
	if errs := ok.Validate(); len(errs) != 0 {
		t.Fatalf("Validate = %v", errs)
	}
	bad := Fields{Name: "", Expression: "1.5 > 1", Purpose: "categorisation", Priority: 5000}.Normalized()
	fields := map[string]bool{}
	for _, e := range bad.Validate() {
		fields[e.Field] = true
	}
	for _, want := range []string{"name", "expression", "purpose", "priority"} {
		if !fields[want] {
			t.Errorf("no error on %s: %v", want, bad.Validate())
		}
	}
	if NameKey("  A  b ") != "a b" {
		t.Error("NameKey")
	}
}

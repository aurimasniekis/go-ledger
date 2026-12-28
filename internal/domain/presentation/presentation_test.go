package presentation

import (
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

func TestCheckValue(t *testing.T) {
	for _, tc := range []struct {
		field Field
		value string
		ok    bool
	}{
		{FieldTitle, "Fresh Market", true},
		{FieldTitle, strings.Repeat("ą", MaxValue), true},
		{FieldTitle, strings.Repeat("ą", MaxValue+1), false},
		{FieldTitle, "", false},
		{FieldTitle, "a\x1bb", false},
		{FieldBranch, "Riverside, Vilnius", true},
		{FieldKind, "purchase", true},
		{FieldKind, "shopping", false},
		{Field("note"), "x", false},
	} {
		if got := len(CheckValue(tc.field, tc.value)) == 0; got != tc.ok {
			t.Errorf("CheckValue(%s, %.20q) ok = %v, want %v", tc.field, tc.value, got, tc.ok)
		}
	}
}

func TestAutomaticValidate(t *testing.T) {
	ptr := func(s string) *string { return &s }
	good := Automatic{Origin: organisation.OriginModel, Source: "assistant:x", Title: ptr("  Fresh   Market "), Kind: ptr("purchase")}
	if errs := good.Validate(); len(errs) != 0 {
		t.Errorf("a good proposal: %v", errs)
	}
	if v := good.Values()[FieldTitle]; v != "Fresh Market" {
		t.Errorf("title %q, want it normalized", v)
	}
	for name, a := range map[string]Automatic{
		"a person's origin": {Origin: organisation.OriginUser, Source: "x"},
		"no source":         {Origin: organisation.OriginRule},
		"unknown kind":      {Origin: organisation.OriginRule, Source: "x", Kind: ptr("nope")},
		"empty title":       {Origin: organisation.OriginRule, Source: "x", Title: ptr(" ")},
		"bad payment":       {Origin: organisation.OriginRule, Source: "x", FeeOf: ptr("nope")},
	} {
		if len(a.Validate()) == 0 {
			t.Errorf("%s was accepted", name)
		}
	}
}

package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"
)

// bankTextIn reports where any of texts occurs in a JSON answer, one entry per
// string value, as `path contains "text"`. Pass only fixture bank text, never
// real data. Each text must hold a space: identifiers, cursors, codes and times
// never do, so a hit cannot be chance. A short word such as "RENT" can turn up
// inside a random ULID.
func bankTextIn(t *testing.T, body []byte, texts ...string) []string {
	t.Helper()
	for _, s := range texts {
		if !strings.Contains(s, " ") {
			t.Fatalf("bankTextIn: %q has no space, so it could occur by chance", s)
		}
	}
	var doc any
	if err := json.Unmarshal(body, &doc); err != nil {
		t.Fatalf("bankTextIn: %v", err)
	}
	var found []string
	var walk func(path string, v any)
	walk = func(path string, v any) {
		switch x := v.(type) {
		case map[string]any:
			for _, k := range slices.Sorted(maps.Keys(x)) {
				walk(path+"."+k, x[k])
			}
		case []any:
			for i, e := range x {
				walk(fmt.Sprintf("%s[%d]", path, i), e)
			}
		case string:
			for _, s := range texts {
				if strings.Contains(x, s) {
					found = append(found, fmt.Sprintf("%s contains %q", path, s))
				}
			}
		}
	}
	walk("$", doc)
	return found
}

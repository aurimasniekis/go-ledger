package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The computed members show "(computed)" as their source in the text view.
func TestSettingsTextMarksComputedMembers(t *testing.T) {
	var g ledgerclient.SettingsGroup
	if err := json.Unmarshal([]byte(`{"version":1,"provider":"openai","effective_fields":["description"],"effective_fields_by_route":[{"route":"openai:m","fields":["description"]}],"sources":{"provider":"api"}}`), &g); err != nil {
		t.Fatal(err)
	}
	var b bytes.Buffer
	settingsText(&b, "decision_tasks.alerts", &g)
	n := 0
	for _, l := range strings.Split(b.String(), "\n") {
		if strings.HasPrefix(l, "effective_fields") && strings.Contains(l, "(computed)") {
			n++
		}
	}
	if n != 2 || !strings.Contains(b.String(), "api") {
		t.Errorf("text view:\n%s", b.String())
	}
}

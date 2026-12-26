package httpapi

import (
	"encoding/json"
	"flag"
	"os"
	"slices"
	"testing"

	"go.yaml.in/yaml/v3"
)

// secretsFile lists the members the OpenAPI document marks as secret. The web
// tests read it (web/src/lib/session-end.test.ts) and check that no kept request
// body holds any of them.
const secretsFile = "../../web/src/lib/openapi-secrets.json"

var updateSecrets = flag.Bool("update-openapi-secrets", false, "rewrite "+secretsFile)

// secretMembers collects the names of the properties that are writeOnly or have
// format password. A boolean is a switch, not a secret.
func secretMembers(node any, found map[string]bool) {
	switch n := node.(type) {
	case map[string]any:
		props, _ := n["properties"].(map[string]any)
		for name, p := range props {
			m, _ := p.(map[string]any)
			if (m["writeOnly"] == true || m["format"] == "password") && m["type"] != "boolean" {
				found[name] = true
			}
		}
		for _, v := range n {
			secretMembers(v, found)
		}
	case []any:
		for _, v := range n {
			secretMembers(v, found)
		}
	}
}

func TestOpenAPISecretMembers(t *testing.T) {
	var doc map[string]any
	if err := yaml.Unmarshal(OpenAPIYAML(), &doc); err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	secretMembers(doc, found)
	names := make([]string, 0, len(found))
	for name := range found {
		names = append(names, name)
	}
	slices.Sort(names)
	// One of each kind of mark: without them the walk has stopped working.
	for _, known := range []string{"password", "private_key"} {
		if !found[known] {
			t.Fatalf("%s is not found among %v", known, names)
		}
	}
	want, err := json.MarshalIndent(names, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if *updateSecrets {
		if err := os.WriteFile(secretsFile, want, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	have, err := os.ReadFile(secretsFile)
	if err != nil || string(have) != string(want) {
		t.Errorf("%s is out of date (%v): run go test ./internal/httpapi -run TestOpenAPISecretMembers -update-openapi-secrets", secretsFile, err)
	}
}

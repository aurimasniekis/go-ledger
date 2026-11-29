package config

import (
	"encoding/json"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/google/jsonschema-go/jsonschema"
	"go.yaml.in/yaml/v3"
)

func resolvedSchema(t *testing.T, text string) *jsonschema.Resolved {
	t.Helper()
	var s jsonschema.Schema
	if err := json.Unmarshal([]byte(text), &s); err != nil {
		t.Fatalf("schema is not a valid schema document: %v", err)
	}
	r, err := s.Resolve(nil)
	if err != nil {
		t.Fatalf("schema does not resolve: %v", err)
	}
	return r
}

func validateYAML(t *testing.T, r *jsonschema.Resolved, doc string) error {
	t.Helper()
	var v any
	if err := yaml.Unmarshal([]byte(doc), &v); err != nil {
		t.Fatal(err)
	}
	return r.Validate(v)
}

func TestSchemaInSync(t *testing.T) {
	path := repoFile(t, "config.schema.json")
	want := ExampleSchema()
	if *update {
		if err := os.WriteFile(path, []byte(want), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run: make config-examples)", err)
	}
	if string(got) != want {
		t.Error("config.schema.json is out of date with the configuration definition; run: make config-examples")
	}
}

func TestSchemaCoversEveryKey(t *testing.T) {
	var doc map[string]any
	if err := json.Unmarshal([]byte(ExampleSchema()), &doc); err != nil {
		t.Fatal(err)
	}
	if doc["$schema"] != SchemaDialect {
		t.Errorf("dialect = %v", doc["$schema"])
	}
	for _, f := range Fields() {
		node := doc
		for _, seg := range strings.Split(f.Path, ".") {
			if node["additionalProperties"] != false {
				t.Errorf("%s: parent allows unknown keys", f.Path)
			}
			props, _ := node["properties"].(map[string]any)
			next, ok := props[seg].(map[string]any)
			if !ok {
				t.Fatalf("schema has no entry for %s", f.Path)
			}
			node = next
		}
		if node["description"] != f.Desc || node["x-ledger-env"] != f.Env {
			t.Errorf("%s: description or variable differs from the definition", f.Path)
		}
		if f.Secret {
			if node["writeOnly"] != true || node["x-ledger-secret"] != true || node["default"] != nil {
				t.Errorf("%s: secret must be marked and carry no default", f.Path)
			}
		} else if node["default"] == nil && f.TypeName() != "duration" {
			t.Errorf("%s: no default", f.Path)
		}
	}
}

func TestExampleYAMLValidatesAgainstSchema(t *testing.T) {
	r := resolvedSchema(t, ExampleSchema())
	y, err := os.ReadFile(repoFile(t, "config.example.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if err := validateYAML(t, r, string(y)); err != nil {
		t.Errorf("config.example.yaml does not validate: %v", err)
	}
	for _, empty := range []string{"", "{}", "http:\n"} {
		if err := validateYAML(t, r, empty); err != nil {
			t.Errorf("%q should validate (the loader accepts it): %v", empty, err)
		}
	}
}

func TestSchemaRejectsWhatTheLoaderRejects(t *testing.T) {
	r := resolvedSchema(t, ExampleSchema())
	for name, doc := range map[string]string{
		"unknown top-level key":       "nope: 1\n",
		"unknown nested key":          "http:\n  nope: 1\n",
		"wrong type":                  "http:\n  listen: 12\n",
		"enum violation":              "log:\n  level: loud\n",
		"bad duration":                "database:\n  busy_timeout: soon\n",
		"unquoted number as duration": "database:\n  busy_timeout: 5\n",
		"secret in file":              "kek:\n  value: abc\n",
		"list of numbers":             "alerts:\n  channels: [1]\n",
	} {
		if validateYAML(t, r, doc) == nil {
			t.Errorf("%s: schema accepted %q", name, doc)
		}
	}
	// Every field the loader takes from YAML must also load: a value the
	// schema allows for the log level is accepted by the schema.
	if err := validateYAML(t, r, "log:\n  level: debug\n  format: text\n"); err != nil {
		t.Error(err)
	}
}

// TestSchemaAcceptsWhatTheLoaderAccepts checks, key by key, that a document
// the loader takes is also valid against the schema: the default, null, and
// for durations a quoted bare "0" and padded or sign-prefixed forms.
func TestSchemaAcceptsWhatTheLoaderAccepts(t *testing.T) {
	r := resolvedSchema(t, ExampleSchema())
	doc := func(path, val string) string {
		segs := strings.Split(path, ".")
		var b strings.Builder
		for i, s := range segs {
			b.WriteString(strings.Repeat("  ", i) + s + ":")
			if i < len(segs)-1 {
				b.WriteString("\n")
			}
		}
		b.WriteString(" " + val + "\n")
		return b.String()
	}
	check := func(f Field, val string) {
		y := doc(f.Path, val)
		var target Config
		tv := reflect.ValueOf(&target).Elem()
		if ps := applyYAML("t.yaml", []byte(y), fields(), tv, map[string]string{}); len(ps) > 0 {
			t.Errorf("%s=%s: loader refused: %v", f.Path, val, ps)
			return
		}
		if err := validateYAML(t, r, y); err != nil {
			t.Errorf("%s=%s: loader accepts, schema refuses: %v", f.Path, val, err)
		}
	}
	for _, f := range Fields() {
		if f.Secret {
			continue
		}
		check(f, "null")
		switch f.TypeName() {
		case "duration":
			for _, v := range []string{`"0"`, `" 5s "`, `".5s"`, `"5.s"`, `"+5s"`, `"1h30m"`} {
				check(f, v)
			}
		case "string":
			if f.Default != "" {
				check(f, strconv.Quote(f.Default))
			}
		}
		for _, e := range f.Enum {
			check(f, strconv.Quote(e))
		}
	}
}

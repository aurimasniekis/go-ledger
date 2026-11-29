package config

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

// SchemaDialect is the JSON Schema dialect of the generated schema.
const SchemaDialect = "https://json-schema.org/draft/2020-12/schema"

// durationPattern follows the grammar of the loader's
// time.ParseDuration(strings.TrimSpace(raw)): optional surrounding space, an
// optional sign, then a bare 0 or one or more decimal numbers (a fraction
// may omit either side of the dot) each followed by a unit. Signs and ranges
// are left to the validators; the pattern never rejects what the loader takes.
const durationPattern = `^\s*[-+]?(0|(([0-9]+(\.[0-9]*)?|\.[0-9]+)(ns|us|µs|μs|ms|s|m|h))+)\s*$`

// ExampleSchema renders config.schema.json: a JSON Schema (draft 2020-12) of
// the YAML configuration file, generated from the same field definitions as
// the environment reference and the example files. It is the output of
// "ledger config schema". It describes the file the loader accepts: unknown
// keys are refused (additionalProperties false), a secret key is listed with
// writeOnly and x-ledger-secret so a reader knows it exists, but is refused in
// the file exactly as the loader refuses it (the "not" keyword), so a secret
// can only come from the environment. It carries defaults, never configured
// values.
//
// Enumerations come from the enum tag. Numeric and duration ranges are not
// emitted: the validators state them in code and prose, not as data, and a
// bound derived by guessing would be invented.
func ExampleSchema() string { return schemaOf(fields()) }

func schemaOf(fs []Field) string {
	root := map[string]any{
		"$schema": SchemaDialect,
		"title":   "Ledger configuration",
		"description": "Schema of the Ledger YAML configuration file, generated from the configuration definition by \"ledger config schema\"; do not edit by hand. " +
			"Every key also has an environment variable (x-ledger-env) and, except secrets, a flag (x-ledger-flag). " +
			"A secret key (writeOnly, x-ledger-secret) is environment-only: the file may not contain it. " +
			"Cross-key rules, such as the key-encryption key being required (kek.value or kek.file), are checked by \"ledger config check\", not by this schema.",
		"type":                 []string{"object", "null"},
		"additionalProperties": false,
		"properties":           map[string]any{},
	}
	for _, f := range fs {
		segs := strings.Split(f.Path, ".")
		node := root
		for _, s := range segs[:len(segs)-1] {
			props := node["properties"].(map[string]any)
			child, ok := props[s].(map[string]any)
			if !ok {
				child = map[string]any{"type": []string{"object", "null"}, "additionalProperties": false, "properties": map[string]any{}}
				props[s] = child
			}
			node = child
		}
		node["properties"].(map[string]any)[segs[len(segs)-1]] = leafSchema(f)
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(root); err != nil {
		panic("config: schema does not encode: " + err.Error())
	}
	return b.String()
}

func leafSchema(f Field) map[string]any {
	s := map[string]any{"description": f.Desc, "x-ledger-env": f.Env}
	if f.Secret {
		// Refused in the file (the loader says "secrets must not be written
		// in the config file"); described so the key is discoverable.
		s["writeOnly"] = true
		s["x-ledger-secret"] = true
		s["not"] = map[string]any{}
		return s
	}
	s["x-ledger-flag"] = f.FlagName()
	var typ string
	switch f.TypeName() {
	case "integer":
		typ = "integer"
		n := int64(0)
		if f.Default != "" {
			n, _ = strconv.ParseInt(f.Default, 10, 64)
		}
		s["default"] = n
	case "boolean":
		typ = "boolean"
		s["default"] = f.Default == "true"
	case "list":
		typ = "array"
		s["items"] = map[string]any{"type": "string"}
		items := []string{}
		if f.Default != "" {
			for _, p := range strings.Split(f.Default, ",") {
				items = append(items, strings.TrimSpace(p))
			}
		}
		s["default"] = items
	case "duration":
		typ = "string"
		s["pattern"] = durationPattern
		if f.Default != "" {
			if _, err := time.ParseDuration(f.Default); err == nil {
				s["default"] = f.Default
			}
		}
	default:
		typ = "string"
		s["default"] = f.Default
		if len(f.Enum) > 0 {
			// null stays valid: the loader skips a null value.
			enum := make([]any, 0, len(f.Enum)+1)
			for _, e := range f.Enum {
				enum = append(enum, e)
			}
			s["enum"] = append(enum, nil)
		}
	}
	// The loader skips a key whose value is null, so null is accepted.
	s["type"] = []string{typ, "null"}
	return s
}

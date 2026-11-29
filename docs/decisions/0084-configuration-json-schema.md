# ADR-0084: Configuration JSON Schema

Status: accepted. Extends ADR-0004 (Examples are generated).

## Context

The deliverables list a configuration schema next to `config check`, `config env`, the example YAML and `.env.example`. The last four exist and are generated from the typed configuration (ADR-0004); a machine-readable schema did not, so editors and tools could not validate or complete `config.yaml`.

## Decision

1. **Generated from the same definition.** `config.ExampleSchema()` walks the `Config` struct tags (`cfg`, `default`, `desc`, `secret`, `enum`) exactly as the example files do. `ledger config schema` prints it; `config.schema.json` at the repository root is the committed copy, written by `make config-examples`. `TestSchemaInSync` fails when it differs from the definition, like `TestExamplesInSync`.
2. **Draft 2020-12.** Each group is an object with `additionalProperties: false` (the loader refuses unknown keys), each leaf has its description, default, and a type that also admits `null` (the loader skips a null value). Enumerations come from the `enum` tag, with `null` added to the list because `enum` is checked apart from `type`. Durations are strings (the loader refuses an unquoted number) with a pattern following the `time.ParseDuration` grammar after the loader trims surrounding space: optional sign, a bare `0`, or number-unit groups such as `.5s` and `5.s`; lists are arrays of strings. The environment variable and flag of each key are given as `x-ledger-env` and `x-ledger-flag`, so the schema documents the variable mapping of ADR-0004.
3. **Secrets are marked, never valued.** A secret key appears with `writeOnly`, `x-ledger-secret` and a `not: {}` that makes it invalid in the file, matching the loader ("secrets must not be written in the config file"); it has no default and no flag. The schema never contains a configured value.
4. **Validated by test.** `config.example.yaml` must validate against the schema (`github.com/google/jsonschema-go`, already a dependency, no new module), and a set of loader-rejected documents (unknown key, wrong type, bad enum or duration, a secret in the file) must fail validation.

## Not modelled / limits

- **No numeric or duration ranges.** The validators state ranges in code and in the description prose, not as data; deriving `minimum`/`maximum` would be guessing, so the ranges stay in each description and `config check` enforces them.
- **No cross-key rules.** For example the key-encryption key being required (`kek.value` or `kek.file`), and checks that need other layers or the network, are `config check` territory; the schema validates the file alone, and an empty file validates.
- **Schema accepts, loader rejects.** These are missing constraints, not false rejections: hexadecimal or overflowing integers (`0x10` has the `!!int` tag but is parsed in base 10), and `1.0` for an integer key (integer-valued in JSON Schema, refused by the loader). Signs and ranges of durations are checked by the validators.
- The schema describes the YAML file only. Environment variables and flags are validated by the loader.

## Consequences

- Editors with YAML language support can validate and complete the file by pointing at `config.schema.json`.
- A new key reaches the schema by regenerating (`make config-examples`); forgetting fails the drift test.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The decision-providers and decision-tasks commands manage the settings of
// the decision layer through a running server's API (task S8, ADR-0066 point
// 8). Both need integrations:read to read and integrations:write to change;
// every change is a sensitive write, so it needs the root token of the root
// account. A provider's API key is a secret: it is read from a file on this
// machine or from standard input, never from a command-line value, and is
// never printed.

func init() {
	providerUsage := "[--version N]"
	mgmtVerbs["decision-providers"] = map[string]verb{
		"list": {"list   (the decision providers with version, pins and apply state; needs integrations:read)", decisionObjectsList("decision-providers")},
		"get":  {"get <provider>   (openrouter, openai, anthropic or typesafe: the effective settings; the API key is shown only as set or unset)", decisionObjectGet("decision-providers")},
		"set": {"set <provider> [allowed_upstreams=a,b] [--unset member]... [--api-key-file PATH | --api-key-stdin] [--clear-api-key] " + providerUsage +
			"   (the API key is read from a file or standard input and is never shown; --clear-api-key removes the stored key; needs integrations:write and the root token)", decisionObjectSet("decision-providers")},
		"reset": {"reset <provider> " + providerUsage + "   (remove the stored settings and key no configuration layer pins; needs integrations:write and the root token)", decisionObjectReset("decision-providers")},
	}
	mgmtVerbs["decision-tasks"] = map[string]verb{
		"list":  {"list   (the decision tasks with version, pins and apply state; needs integrations:read)", decisionObjectsList("decision-tasks")},
		"get":   {"get <task>   (categorisation, label_suggestion, alerts or payment_matching: the effective settings and their sources)", decisionObjectGet("decision-tasks")},
		"set":   {"set <task> member=value... [--unset member]... [--version N]   (members: enabled, provider, model, capability, timeout, monthly_requests, retries, auto_apply, auto_apply_min_confidence, fields, fallback; a list is comma-separated; the ADR-0060 rules apply; needs integrations:write and the root token)", decisionObjectSet("decision-tasks")},
		"reset": {"reset <task> " + providerUsage + "   (remove the stored settings no configuration layer pins; needs integrations:write and the root token)", decisionObjectReset("decision-tasks")},
	}
}

// decisionAPI holds the client calls of one kind of keyed object.
type decisionAPI struct {
	list   func(*ledgerclient.Client, context.Context) ([]ledgerclient.DecisionObjectSummary, error)
	get    func(*ledgerclient.Client, context.Context, string) (*ledgerclient.SettingsGroup, error)
	update func(*ledgerclient.Client, context.Context, string, int64, ledgerclient.MergePatch) (*ledgerclient.SettingsGroup, error)
	reset  func(*ledgerclient.Client, context.Context, string, int64) (*ledgerclient.SettingsGroup, error)
}

func decisionAPIOf(cmd string) decisionAPI {
	if cmd == "decision-providers" {
		return decisionAPI{(*ledgerclient.Client).ListDecisionProviders, (*ledgerclient.Client).GetDecisionProvider,
			(*ledgerclient.Client).UpdateDecisionProvider, (*ledgerclient.Client).ResetDecisionProvider}
	}
	return decisionAPI{(*ledgerclient.Client).ListDecisionTasks, (*ledgerclient.Client).GetDecisionTask,
		(*ledgerclient.Client).UpdateDecisionTask, (*ledgerclient.Client).ResetDecisionTask}
}

func decisionObjectsList(cmd string) func(*mgmt, context.Context, []string) int {
	api := decisionAPIOf(cmd)
	return func(m *mgmt, _ context.Context, args []string) int {
		return m.runLeaf(cmd+" list", args, func(ctx context.Context, c *ledgerclient.Client) error {
			items, err := api.list(c, ctx)
			if err != nil {
				return err
			}
			return m.emit(items, func(w io.Writer) {
				tw := table(w, "NAME", "VERSION", "PINNED", "APPLY", "UPDATED")
				for _, it := range items {
					updated := "-"
					if it.UpdatedAt != nil {
						updated = it.UpdatedAt.UTC().Format("2006-01-02T15:04:05Z")
					}
					row(tw, it.Name, it.Version, it.Pinned, applyText(it.ApplyState), updated)
				}
				_ = tw.Flush()
			})
		})
	}
}

func decisionObjectGet(cmd string) func(*mgmt, context.Context, []string) int {
	api := decisionAPIOf(cmd)
	return func(m *mgmt, _ context.Context, args []string) int {
		fs := m.flags(cmd + " get")
		name, rc := m.parse(fs, args, true)
		if rc != 0 {
			return max(rc, 0)
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			g, err := api.get(c, ctx, name)
			if err != nil {
				return err
			}
			return m.emit(viewOf(name, g), func(w io.Writer) { settingsText(w, name, g) })
		})
	}
}

// maxAPIKeyBytes bounds a key read from a file or standard input (the server
// accepts at most 64 KiB).
const maxAPIKeyBytes = 64 << 10

func (e mgmtEnv) stdin() io.Reader {
	if e.Stdin != nil {
		return e.Stdin
	}
	return os.Stdin
}

// readAPIKey reads the key from r: at most maxAPIKeyBytes, trailing line
// breaks removed, never empty. The error never includes what was read.
func readAPIKey(r io.Reader) (string, error) {
	data, err := io.ReadAll(io.LimitReader(r, maxAPIKeyBytes+1))
	if err != nil {
		return "", errors.New("cannot read the API key")
	}
	if len(data) > maxAPIKeyBytes {
		return "", fmt.Errorf("the API key is longer than %d bytes", maxAPIKeyBytes)
	}
	key := strings.TrimRight(string(data), "\r\n")
	if strings.TrimSpace(key) == "" {
		return "", errors.New("the API key is empty")
	}
	if !utf8.ValidString(key) || bytes.ContainsAny([]byte(key), "\x00") {
		return "", errors.New("the API key is not text")
	}
	return key, nil
}

func decisionObjectSet(cmd string) func(*mgmt, context.Context, []string) int {
	api := decisionAPIOf(cmd)
	return func(m *mgmt, _ context.Context, args []string) int {
		fs := m.flags(cmd + " set")
		var version int64
		var unset multi
		var keyFile string
		var keyStdin, clearKey bool
		fs.Int64Var(&version, "version", 0, "")
		fs.Var(&unset, "unset", "")
		if cmd == "decision-providers" {
			fs.StringVar(&keyFile, "api-key-file", "", "")
			fs.BoolVar(&keyStdin, "api-key-stdin", false, "")
			fs.BoolVar(&clearKey, "clear-api-key", false, "")
		}
		name, assigns, rc := m.groupAndAssignments(fs, args)
		if rc != 0 {
			return rc
		}
		given := 0
		for _, b := range []bool{keyFile != "", keyStdin, clearKey} {
			if b {
				given++
			}
		}
		switch {
		case given > 1:
			say(m.stderr, cmd+" set: use only one of --api-key-file, --api-key-stdin and --clear-api-key")
			return 2
		case len(assigns) == 0 && len(unset) == 0 && given == 0:
			say(m.stderr, cmd+" set: give at least one member=value, --unset member or an API key option")
			return 2
		}
		// The key is read before anything is sent, so a bad file stops here.
		var key *string
		switch {
		case keyFile != "":
			data, err := m.env.readFile(keyFile)
			if err != nil {
				say(m.stderr, "ledger: cannot read the API key file")
				return 2
			}
			k, err := readAPIKey(bytes.NewReader(data))
			if err != nil {
				say(m.stderr, "ledger: "+err.Error())
				return 2
			}
			key = &k
		case keyStdin:
			k, err := readAPIKey(m.env.stdin())
			if err != nil {
				say(m.stderr, "ledger: "+err.Error())
				return 2
			}
			key = &k
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			cur, err := api.get(c, ctx, name)
			if err != nil {
				return err
			}
			patch := ledgerclient.MergePatch{}
			for _, a := range assigns {
				k, v, ok := strings.Cut(a, "=")
				if !ok || k == "" {
					// Never echo the argument: it may be a key given by mistake.
					return errors.New("an argument is not member=value")
				}
				if k == "api_key" {
					return errors.New("api_key is a secret: use --api-key-file or --api-key-stdin, not a command-line value")
				}
				raw, err := decisionSettingValue(cur.Values[k], v)
				if err != nil {
					return fmt.Errorf("%s: %w", printable(k), err)
				}
				patch[k] = raw
			}
			for _, k := range unset {
				if _, dup := patch[k]; dup {
					return fmt.Errorf("%s is both set and --unset", printable(k))
				}
				patch[k] = nil
			}
			switch {
			case key != nil:
				patch["api_key"] = *key
			case clearKey:
				patch["api_key"] = nil
			}
			v := version
			if v == 0 {
				v = cur.Version
			}
			g, err := api.update(c, ctx, name, v, patch)
			if err != nil {
				return err
			}
			return m.emit(viewOf(name, g), func(w io.Writer) { settingsText(w, name, g) })
		})
	}
}

// decisionSettingValue is [settingValue] for the decision members, where a
// list may currently be null or absent and an empty text is allowed.
func decisionSettingValue(current json.RawMessage, text string) (json.RawMessage, error) {
	if bytes.Equal(bytes.TrimSpace(current), []byte("null")) {
		current = []byte("[")
	}
	return settingValue(current, text)
}

func decisionObjectReset(cmd string) func(*mgmt, context.Context, []string) int {
	api := decisionAPIOf(cmd)
	return func(m *mgmt, _ context.Context, args []string) int {
		fs := m.flags(cmd + " reset")
		var version int64
		fs.Int64Var(&version, "version", 0, "")
		name, rc := m.parse(fs, args, true)
		if rc != 0 {
			return max(rc, 0)
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			v := version
			if v == 0 {
				cur, err := api.get(c, ctx, name)
				if err != nil {
					return err
				}
				v = cur.Version
			}
			g, err := api.reset(c, ctx, name, v)
			if err != nil {
				return err
			}
			return m.emit(viewOf(name, g), func(w io.Writer) { settingsText(w, name, g) })
		})
	}
}

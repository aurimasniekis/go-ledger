package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The settings commands read and change Ledger's runtime settings through a
// running server's API (ADR-0066, task S1b). Group members are named as in the
// representation; dotted names such as refresh.interval are flat. The host
// commands "settings show" and "settings reset --host" are in settings_host.go.

func init() {
	mgmtVerbs["settings"] = map[string]verb{
		"list":       {"list   (the settings groups with version, pins and apply state; needs settings:read)", settingsList},
		"get":        {"get <group>   (effective values with the source of each; needs settings:read)", settingsGet},
		"deployment": {"deployment   (the read-only deployment settings and where each comes from; needs settings:read)", settingsDeployment},
		"set":        {"set <group> member=value... [--unset member]... [--version N] [--reclassify]   (a value of the member's type: true/false, a whole number, text such as 30s, or a comma-separated list; --unset removes the stored value; --reclassify confirms a change of the reporting time zone, which reclassifies due dates and monthly views; needs settings:write)", settingsSet},
		"reset":      {"reset <group> [--version N] [--reclassify]   (remove the stored values of every member no configuration layer pins; --reclassify confirms removing a reporting time zone set through the API; needs settings:write. On the host with the server stopped: reset --host, see ledger settings show -h)", settingsReset},
	}
}

func settingsList(m *mgmt, _ context.Context, args []string) int {
	return m.runLeaf("settings list", args, func(ctx context.Context, c *ledgerclient.Client) error {
		items, err := c.ListSettings(ctx)
		if err != nil {
			return err
		}
		return m.emit(items, func(w io.Writer) {
			tw := table(w, "GROUP", "VERSION", "PINNED", "APPLY", "UPDATED")
			for _, it := range items {
				updated := "-"
				if it.UpdatedAt != nil {
					updated = it.UpdatedAt.UTC().Format(time.RFC3339)
				}
				row(tw, it.Group, it.Version, it.Pinned, applyText(it.ApplyState), updated)
			}
			_ = tw.Flush()
		})
	})
}

func applyText(a ledgerclient.SettingsApplyState) string {
	if a.Code != "" {
		return a.State + " (" + a.Code + ")"
	}
	return a.State
}

// settingsView is the JSON output of "settings get": the group as the server
// sent it, the read-only members apart from the values.
type settingsView struct {
	Group      string                          `json:"group"`
	Version    int64                           `json:"version"`
	UpdatedAt  *time.Time                      `json:"updated_at"`
	ApplyState ledgerclient.SettingsApplyState `json:"apply_state"`
	Pinned     []string                        `json:"pinned"`
	Sources    map[string]string               `json:"sources"`
	Values     map[string]json.RawMessage      `json:"values"`
}

func viewOf(name string, g *ledgerclient.SettingsGroup) settingsView {
	return settingsView{Group: name, Version: g.Version, UpdatedAt: g.UpdatedAt, ApplyState: g.ApplyState, Pinned: g.Pinned, Sources: g.Sources, Values: g.Values}
}

func settingsText(w io.Writer, name string, g *ledgerclient.SettingsGroup) {
	updated := "never written"
	if g.UpdatedAt != nil {
		updated = g.UpdatedAt.UTC().Format(time.RFC3339)
	}
	kv(w, "group", name, "version", strconv.FormatInt(g.Version, 10), "updated", updated, "apply", applyText(g.ApplyState))
	_, _ = fmt.Fprintln(w)
	names := make([]string, 0, len(g.Values))
	for k := range g.Values {
		names = append(names, k)
	}
	sort.Strings(names)
	pinned := map[string]bool{}
	for _, p := range g.Pinned {
		pinned[p] = true
	}
	tw := table(w, "MEMBER", "VALUE", "SOURCE", "PINNED")
	for _, k := range names {
		src := g.Sources[k]
		if src == "" && (k == "effective_fields" || k == "effective_fields_by_route") {
			src = "(computed)" // read-only, worked out by the server on every read
		}
		row(tw, k, string(g.Values[k]), src, pinned[k])
	}
	_ = tw.Flush()
}

func settingsGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("settings get")
	name, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		g, err := c.GetSettingsGroup(ctx, name)
		if err != nil {
			return err
		}
		return m.emit(viewOf(name, g), func(w io.Writer) { settingsText(w, name, g) })
	})
}

func settingsDeployment(m *mgmt, _ context.Context, args []string) int {
	return m.runLeaf("settings deployment", args, func(ctx context.Context, c *ledgerclient.Client) error {
		items, err := c.GetDeploymentSettings(ctx)
		if err != nil {
			return err
		}
		return m.emit(items, func(w io.Writer) {
			tw := table(w, "KEY", "VALUE", "SOURCE")
			for _, it := range items {
				v := string(it.Value)
				if it.Set != nil {
					v = map[bool]string{true: "<set>", false: "<unset>"}[*it.Set]
				}
				row(tw, it.Key, v, it.Source)
			}
			_ = tw.Flush()
		})
	})
}

// groupAndAssignments parses "<group> member=value... [flags]" with flags and
// assignments in any order.
func (m *mgmt) groupAndAssignments(fs *flag.FlagSet, args []string) (group string, pos []string, rc int) {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		say(m.stderr, fs.Name()+": a settings group is required as the first argument")
		return "", nil, 2
	}
	group, args = args[0], args[1:]
	for {
		if err := fs.Parse(args); err != nil {
			return "", nil, 2
		}
		if fs.NArg() == 0 {
			return group, pos, 0
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

func settingsSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("settings set")
	var version int64
	var unset multi
	var reclassify bool
	fs.Int64Var(&version, "version", 0, "")
	fs.Var(&unset, "unset", "")
	fs.BoolVar(&reclassify, "reclassify", false, "")
	group, assigns, rc := m.groupAndAssignments(fs, args)
	if rc != 0 {
		return rc
	}
	if len(assigns) == 0 && len(unset) == 0 {
		say(m.stderr, "settings set: give at least one member=value or --unset member")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		cur, err := c.GetSettingsGroup(ctx, group)
		if err != nil {
			return err
		}
		patch := ledgerclient.MergePatch{}
		for _, a := range assigns {
			k, v, ok := strings.Cut(a, "=")
			if !ok || k == "" {
				return fmt.Errorf("%q is not member=value", printable(a))
			}
			raw, err := settingValue(cur.Values[k], v)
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
		if reclassify {
			// Write-only: confirms a change of the reporting time zone
			// (ADR-0066 point 6a); the server refuses it on other groups.
			patch[ledgerclient.ReclassifyMember] = true
		}
		v := version
		if v == 0 {
			v = cur.Version
		}
		g, err := c.UpdateSettingsGroup(ctx, group, v, patch)
		if err != nil {
			return err
		}
		return m.emit(viewOf(group, g), func(w io.Writer) { settingsText(w, group, g) })
	})
}

// settingValue turns the text given on the command line into the JSON of a
// member, by the type of its current value: a boolean, a whole number, a
// list (comma-separated) or text (a string or a duration such as 30s). A
// member the group does not have is refused here, before anything is sent.
func settingValue(current json.RawMessage, text string) (json.RawMessage, error) {
	cur := bytes.TrimSpace(current)
	if len(cur) == 0 {
		return nil, fmt.Errorf("no such setting in this group (see ledger settings get)")
	}
	switch {
	case bytes.Equal(cur, []byte("true")), bytes.Equal(cur, []byte("false")):
		b, err := strconv.ParseBool(text)
		if err != nil {
			return nil, fmt.Errorf("expected true or false")
		}
		return json.Marshal(b)
	case cur[0] == '-' || cur[0] >= '0' && cur[0] <= '9':
		n, err := strconv.ParseInt(text, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("expected a whole number")
		}
		return json.Marshal(n)
	case cur[0] == '[':
		list := []string{}
		for _, s := range strings.Split(text, ",") {
			if s = strings.TrimSpace(s); s != "" {
				list = append(list, s)
			}
		}
		return json.Marshal(list)
	}
	return json.Marshal(text)
}

func settingsReset(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("settings reset")
	var version int64
	var reclassify bool
	fs.Int64Var(&version, "version", 0, "")
	fs.BoolVar(&reclassify, "reclassify", false, "")
	name, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v := version
		if v == 0 {
			cur, err := c.GetSettingsGroup(ctx, name)
			if err != nil {
				return err
			}
			v = cur.Version
		}
		g, err := c.ResetSettingsGroup(ctx, name, v, ledgerclient.SettingsWriteOptions{Reclassify: reclassify})
		if err != nil {
			return err
		}
		return m.emit(viewOf(name, g), func(w io.Writer) { settingsText(w, name, g) })
	})
}

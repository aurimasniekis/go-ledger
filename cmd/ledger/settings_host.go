package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/reporting"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
)

// The host commands of ADR-0066 point 11. They open the database directly, so
// the server must be stopped (the instance lock, ADR-0019), and they work on
// the stored settings layer even when it is invalid: they are the way back
// when ledger serve refuses to start. Both are audited with actor system, with
// group and member names, never a value.

const settingsHostUsage = `usage: ledger settings show [flags] [group]
       ledger settings reset --host [flags] [--key member]... [--reclassify] <group>
       ledger settings reseal --old-kek-file <path> [flags]

  Host commands: they open the database named by the configuration (the same
  flags, YAML and environment as ledger serve), so stop ledger serve first.
  "show" prints the stored settings layer, member by member, with a note on
  members the configuration pins and on stored values that are invalid. It
  exits 1 when the stored layer is invalid. "reset --host" removes the stored
  values of a group (all members, or only the --key members, named as in the
  group's representation or by configuration key); the members fall back to
  the configuration or the default. Pinned members are reset too: the stored
  value of a pinned member is unused, and the operator asked for it. Removing
  a reporting time zone set through the API that differs from the captured
  zone reclassifies due dates and monthly views: it is refused unless
  --reclassify is given, and then audited. Without --host, "ledger settings
  reset <group>" resets through the API of a running server with a token
  (ledger settings help); it takes --reclassify too.
  "reseal" seals every integration secret stored through the API again with
  the configured key (kek.value or kek.file) after a key-encryption key change;
  --old-kek-file names a file holding the previous key. It runs in one
  transaction: values that already open with the configured key are left as
  they are, so it is safe to run again; if any value opens with neither key,
  nothing changes and the owners and secret names (never values) are listed.
  TOTP secrets are not covered: use recovery codes or "ledger auth reset-2fa".`

// runSettings implements "ledger settings": list, get, set, reset and
// deployment go to a running server through its API with a token; show and
// "reset --host" work on the database of a stopped server.
func runSettings(args []string, stdout, stderr io.Writer, env opsEnv, menv mgmtEnv) int {
	if len(args) > 0 {
		switch {
		case args[0] == "help" || args[0] == "-h" || args[0] == "--help":
			mgmtUsage(stdout, "settings")
			say(stdout)
			say(stdout, settingsHostUsage)
			return 0
		case args[0] == "show":
			return settingsShow(args[1:], stdout, stderr, env)
		case args[0] == "reseal":
			return runSettingsReseal(args[1:], stdout, stderr, env)
		case args[0] == "reset" && hasFlag(args[1:], "host"):
			return settingsHostReset(args[1:], stdout, stderr, env)
		}
	}
	return runMgmt(append([]string{"settings"}, args...), stdout, stderr, menv)
}

// hasFlag reports whether args name the boolean flag --name before any "--".
func hasFlag(args []string, name string) bool {
	for _, a := range args {
		if a == "--" {
			return false
		}
		if a == "-"+name || a == "--"+name || strings.HasPrefix(a, "-"+name+"=") || strings.HasPrefix(a, "--"+name+"=") {
			return true
		}
	}
	return false
}

// parseInterspersed parses flags that may come before, between or after the
// positional arguments, and returns the positional ones.
func parseInterspersed(fs *flag.FlagSet, args []string) ([]string, error) {
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		if fs.NArg() == 0 {
			return pos, nil
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

// hostSettings is what a host command works on: the configuration without its
// stored layer and the open database.
type hostSettings struct {
	res   *config.Result
	db    *store.DB
	store *settingsstore.Store
	close func()
}

// openHostSettings loads the configuration like ledger serve does and opens
// the database under the instance lock. The returned code is -1 on success.
func openHostSettings(ctx context.Context, fl *config.Flags, stderr io.Writer, env opsEnv, cmd string) (*hostSettings, int) {
	opts := fl.Options()
	opts.LookupEnv, opts.ReadFile, opts.Environ = env.Options.LookupEnv, env.Options.ReadFile, env.Options.Environ
	// As in ledger serve, a runtime setting's validation waits for the stored
	// layer, which these commands judge with it.
	opts.Defer = runtimeKey
	res, err := config.Load(opts)
	if err != nil {
		var ce *config.Error
		if errors.As(err, &ce) {
			warnUnknown(stderr, ce.UnknownEnv)
		}
		say(stderr, "ledger: "+err.Error())
		return nil, 1
	}
	path := res.Config.Database.Path
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			say(stderr, fmt.Sprintf("ledger %s: there is no database at %s, so nothing is stored (check the configuration names the database ledger serve uses)", cmd, path))
			return nil, 1
		}
		say(stderr, "ledger "+cmd+": "+err.Error())
		return nil, 1
	}
	lock, err := store.LockInstance(path)
	if err != nil {
		say(stderr, "ledger "+cmd+": "+err.Error()+"; stop it first")
		return nil, 1
	}
	db, err := store.Open(ctx, path, store.Options{BusyTimeout: res.Config.Database.BusyTimeout})
	if err != nil {
		_ = lock.Close()
		say(stderr, "ledger "+cmd+": "+err.Error())
		return nil, 1
	}
	return &hostSettings{res: res, db: db, store: settingsstore.New(db, store.NewAuditLog(db), env.Now, nil),
		close: func() { _ = db.Close(); _ = lock.Close() }}, -1
}

func settingsShow(args []string, stdout, stderr io.Writer, env opsEnv) int {
	fs := flag.NewFlagSet("ledger settings show", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { say(stderr, settingsHostUsage) }
	fl := config.RegisterFlags(fs)
	pos, err := parseInterspersed(fs, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if len(pos) > 1 {
		say(stderr, "ledger settings show: at most one group")
		return 2
	}
	only := ""
	if len(pos) == 1 {
		only = pos[0]
		if !reg.NamePattern.MatchString(only) {
			say(stderr, "ledger settings show: not a settings group name")
			return 2
		}
	}
	ctx := context.Background()
	h, code := openHostSettings(ctx, fl, stderr, env, "settings show")
	if h == nil {
		return code
	}
	defer h.close()
	rows, err := h.store.Groups(ctx)
	if err != nil {
		say(stderr, "ledger settings show: "+err.Error())
		return 1
	}
	target, shown := "*", "*"
	if only != "" {
		target, shown = only, only
	}
	if err := store.NewAuditLog(h.db).Record(ctx, audit.Event{Action: audit.SettingsShown, Actor: audit.System, TargetType: settingsstore.TargetType,
		TargetID: target, At: env.now().UTC(), Details: map[string]string{"group": shown}}); err != nil {
		say(stderr, "ledger settings show: "+err.Error())
		return 1
	}
	_, invalid := settings.Effective(h.res, rows)
	printStored(stdout, h.res, rows, only, problemsByKey(invalid), settings.StoredSecretInfo(h.res, rows))
	if invalid != nil {
		say(stderr, "ledger settings show: the stored settings are invalid: "+oneLine(invalid))
		err = invalid
		say(stderr, "  "+recoveryHint(err))
		return 1
	}
	return 0
}

// oneLine is an error's text on one printable line.
func oneLine(err error) string {
	return printable(strings.Join(strings.Fields(err.Error()), " "))
}

// problemsByKey maps each configuration key an invalid stored layer names to
// what is wrong with it.
func problemsByKey(err error) map[string]string {
	var ce *config.Error
	if !errors.As(err, &ce) {
		return nil
	}
	out := map[string]string{}
	for _, p := range ce.Problems {
		if p.Key != "" {
			out[p.Key] = p.Msg
		}
	}
	return out
}

// printStored prints the stored rows (one group when only is set). problems
// marks members the stored layer's validation names.
func printStored(w io.Writer, res *config.Result, rows []reg.Stored, only string, problems map[string]string, secrets map[string]settings.SecretInfo) {
	n := 0
	for _, r := range rows {
		if only != "" && r.Name != only {
			continue
		}
		n++
		g, known := reg.Lookup(r.Name)
		head := fmt.Sprintf("%s  (version %d, updated %s)", r.Name, r.Version, r.UpdatedAt.UTC().Format("2006-01-02T15:04:05Z"))
		if !known {
			head += "  [unknown group]"
		}
		say(w, printable(head))
		names := make([]string, 0, len(r.Values))
		for name := range r.Values {
			names = append(names, name)
		}
		sort.Strings(names)
		if len(names) == 0 {
			say(w, "  (nothing stored)")
		}
		for _, name := range names {
			line := fmt.Sprintf("  %s = %s", name, string(r.Values[name]))
			m, ok := g.Member(name)
			switch {
			case !ok:
				line += "  [not a member of the group]"
			default:
				if _, err := config.NormalizeStored(m.Key, r.Values[name]); err != nil {
					line += "  [invalid: " + err.Error() + "]"
				} else if msg, bad := problems[m.Key]; bad {
					line += "  [invalid: " + msg + "]"
				}
				if src := res.Sources[m.Key]; config.Pinned(src) {
					line += "  [pinned by " + config.Layer(src) + ": the stored value is not used]"
				}
			}
			say(w, printable(line))
		}
		// Secrets: only the companions, never a value.
		for _, m := range g.Members {
			if !m.Secret {
				continue
			}
			si, ok := secrets[m.Key]
			if !ok {
				continue
			}
			line := fmt.Sprintf("  %s: secret, set, source %s", m.Name, si.Source)
			if si.Unreadable {
				line += ", unreadable (does not open with the configured key-encryption key)"
			}
			say(w, printable(line))
		}
	}
	switch {
	case n > 0:
	case only != "":
		say(w, "nothing stored for group "+printable(only))
	default:
		say(w, "nothing is stored: every setting comes from the configuration or its default")
	}
}

func settingsHostReset(args []string, stdout, stderr io.Writer, env opsEnv) int {
	fs := flag.NewFlagSet("ledger settings reset", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { say(stderr, settingsHostUsage) }
	fl := config.RegisterFlags(fs)
	host := fs.Bool("host", false, "open the database directly (the server must be stopped)")
	var keys multi
	fs.Var(&keys, "key", "reset only this member (repeatable), by name or configuration key")
	reclassify := fs.Bool("reclassify", false, "confirm that removing the API reporting zone reclassifies due dates and monthly views")
	pos, err := parseInterspersed(fs, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if !*host || len(pos) != 1 {
		say(stderr, settingsHostUsage)
		return 2
	}
	group := pos[0]
	if !reg.NamePattern.MatchString(group) {
		say(stderr, "ledger settings reset: not a settings group name")
		return 2
	}
	ctx := context.Background()
	h, code := openHostSettings(ctx, fl, stderr, env, "settings reset")
	if h == nil {
		return code
	}
	defer h.close()
	rows, err := h.store.Groups(ctx)
	if err != nil {
		say(stderr, "ledger settings reset: "+err.Error())
		return 1
	}
	var cur *reg.Stored
	for i := range rows {
		if rows[i].Name == group {
			cur = &rows[i]
		}
	}
	if _, known := reg.Lookup(group); !known && cur == nil {
		say(stderr, "ledger settings reset: no such settings group "+printable(group))
		return 1
	}
	if cur == nil || len(cur.Values) == 0 && len(cur.Secrets) == 0 {
		if len(keys) > 0 {
			// A named key that is not stored is an error, as it is in a group that has other members stored.
			say(stderr, fmt.Sprintf("ledger settings reset: nothing is stored under %q in group %s; nothing changed", printable(keys[0]), printable(group)))
			return 1
		}
		say(stdout, "nothing is stored for group "+printable(group)+"; nothing changed")
		return 0
	}
	g, _ := reg.Lookup(group)
	remove := map[string]bool{}
	// Stored secrets of the group that no configuration layer pins: removed
	// like the API's DELETE does (decision C-S2-hostreset). This is also the
	// offline way out of an unreadable secret.
	removeSecret := map[string]bool{}
	for name := range cur.Secrets {
		if m, ok := g.Member(name); ok && !config.Pinned(h.res.Sources[m.Key]) {
			removeSecret[name] = true
		}
	}
	if len(keys) == 0 {
		for name := range cur.Values {
			remove[name] = true
		}
	}
	if len(keys) > 0 {
		kept := map[string]bool{}
		for _, k := range keys {
			for stored := range cur.Secrets {
				if m, ok := g.Member(stored); (stored == k || ok && m.Key == k) && removeSecret[stored] {
					kept[stored] = true
				}
			}
		}
		removeSecret = kept
	}
	for _, k := range keys {
		name := ""
		for stored := range cur.Values {
			if m, ok := g.Member(stored); stored == k || ok && m.Key == k {
				name = stored
			}
		}
		isSecret := false
		for stored := range removeSecret {
			if m, ok := g.Member(stored); stored == k || ok && m.Key == k {
				isSecret = true
			}
		}
		if name == "" && !isSecret {
			for stored := range cur.Secrets {
				if m, ok := g.Member(stored); stored == k || ok && m.Key == k {
					say(stderr, fmt.Sprintf("ledger settings reset: %q in group %s has a stored secret, but a configuration layer pins it (a configuration layer overrides its stored secrets), so a host reset does not remove it; nothing changed", printable(k), printable(group)))
					return 1
				}
			}
			say(stderr, fmt.Sprintf("ledger settings reset: nothing is stored under %q in group %s; nothing changed", printable(k), printable(group)))
			return 1
		}
		if name != "" {
			remove[name] = true
		}
	}
	removed := make([]string, 0, len(remove))
	for name := range remove {
		removed = append(removed, name)
	}
	sort.Strings(removed)
	secretNames := make([]string, 0, len(removeSecret))
	for name := range removeSecret {
		secretNames = append(secretNames, name)
	}
	sort.Strings(secretNames)
	if len(removed) == 0 && len(secretNames) == 0 {
		// Only secrets that a configuration layer pins are stored: nothing a host reset may remove.
		say(stdout, "nothing is stored for group "+printable(group)+" that a host reset can remove (a configuration layer overrides its stored secrets); nothing changed")
		return 0
	}
	zoneEvent, err := hostReclassification(ctx, h, g, cur.Values, remove)
	if err != nil {
		say(stderr, "ledger settings reset: "+printable(err.Error()))
		return 1
	}
	if zoneEvent != nil && !*reclassify {
		say(stderr, fmt.Sprintf("ledger settings reset: removing the stored reporting time zone changes the zone in force from %s to %s, which reclassifies due dates and monthly views; nothing changed. Repeat with --reclassify to confirm.",
			printable(zoneEvent.Details["from"]), printable(zoneTo(zoneEvent.Details["to"]))))
		return 1
	}
	_, err = h.store.Write(ctx, group, cur.Version, func(c reg.Stored) (reg.Change, error) {
		kept := make(map[string]json.RawMessage, len(c.Values))
		for name, v := range c.Values {
			if !remove[name] {
				kept[name] = v
			}
		}
		ch := reg.Change{Values: kept}
		if len(removed) > 0 {
			ch.Events = append(ch.Events, audit.Event{Action: audit.SettingsReset, Actor: audit.System,
				Details: map[string]string{"group": group, "fields": strings.Join(removed, ",")}})
		}
		if zoneEvent != nil {
			ch.Events = append(ch.Events, *zoneEvent)
		}
		for _, name := range secretNames {
			if _, stored := c.Secrets[name]; !stored {
				continue
			}
			if ch.Secrets == nil {
				ch.Secrets = map[string]*string{}
			}
			ref := g.SecretRef(name)
			ch.Secrets[name] = nil
			ch.Events = append(ch.Events, audit.Event{Action: reg.ActionSecretCleared, Actor: audit.System,
				Details: map[string]string{"owner_type": ref.OwnerType, "owner": ref.OwnerKey, "secret": name}})
		}
		return ch, nil
	})
	if err != nil {
		say(stderr, "ledger settings reset: "+printable(err.Error()))
		return 1
	}
	say(stdout, fmt.Sprintf("reset group %s: removed the stored value of %s", printable(group), printable(strings.Join(append(removed, secretNames...), ", "))))
	// Say whether the stored layer is valid now, so the operator knows whether
	// ledger serve will start.
	after, err := h.store.Groups(ctx)
	if err == nil {
		_, err = settings.Effective(h.res, after)
	}
	if err != nil {
		say(stderr, "warning: the stored settings are still invalid: "+oneLine(err))
		say(stderr, "  "+recoveryHint(err))
		return 1
	}
	say(stdout, "the stored settings are valid")
	return 0
}

// hostReclassification returns the audit event of a reporting-zone change
// when a host reset removes an API zone that differs from the captured zone
// and no configuration layer sets the zone (ADR-0066 point 6a); nil when the
// reset does not change the zone in force at the next start. The event's
// actor is the system: the host command runs without a signed-in person.
func hostReclassification(ctx context.Context, h *hostSettings, g reg.Group, stored map[string]json.RawMessage, remove map[string]bool) (*audit.Event, error) {
	for name := range remove {
		m, ok := g.Member(name)
		if !ok || !m.Reclassifies || config.Pinned(h.res.Sources[m.Key]) {
			continue
		}
		var api string
		if err := json.Unmarshal(stored[name], &api); err != nil || api == "" {
			continue // not a zone name: nothing in force to reclassify from
		}
		captured, err := reporting.ReadCaptured(ctx, h.db)
		if err != nil {
			return nil, err
		}
		if captured == api {
			continue
		}
		// Nothing captured: the zone at the next start is detected, not known
		// here, so the removal counts as a change and needs --reclassify.
		return &audit.Event{Action: audit.ReportingTimezoneChanged, Actor: audit.System, TargetType: reg.ReclassifyTargetType, TargetID: m.Key,
			Details: map[string]string{"from": api, "to": zoneTo(captured)}}, nil
	}
	return nil, nil
}

// zoneTo names the zone a reset moves to: the captured zone, or, when nothing
// is captured, the zone the next start detects. The audit event records the
// same text, so its "to" is never empty.
func zoneTo(to string) string {
	if to == "" {
		return "the zone detected at the next start"
	}
	return to
}

// recoveryHint names the host commands that fix an invalid stored layer: one
// reset per group the problems point at. ledger serve prints it when it
// refuses to start (ADR-0066 point 11).
func recoveryHint(err error) string {
	groups := invalidGroups(err)
	if len(groups) == 0 {
		return "stop ledger serve, then run \"ledger settings show\" (with the same configuration) to see the stored settings"
	}
	cmds := make([]string, len(groups))
	for i, g := range groups {
		cmds[i] = "\"ledger settings reset " + g + " --host\""
	}
	return "with ledger serve stopped and the same configuration, run \"ledger settings show\" to see the stored settings, and " +
		strings.Join(cmds, " and ") + " to remove the stored values of the group" + plural(len(groups)) + " named"
}

// runtimeKey reports whether a configuration key is a runtime setting
// (ADR-0066): a member of a settings group, whose value the stored layer can
// still supply after the configuration is loaded.
func runtimeKey(key string) bool {
	_, _, ok := reg.GroupOfKey(key)
	return ok
}

// storedProblem reports whether any problem of an invalid configuration comes
// from the stored settings layer.
func storedProblem(ce *config.Error) bool {
	for _, p := range ce.Problems {
		if config.Layer(p.Source) == config.LayerAPI {
			return true
		}
	}
	return false
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

// invalidGroups returns, sorted, the settings groups that the problems of an
// invalid stored layer name.
func invalidGroups(err error) []string {
	var ce *config.Error
	if !errors.As(err, &ce) {
		return nil
	}
	seen := map[string]bool{}
	for _, p := range ce.Problems {
		if g := groupOfProblem(p); g != "" {
			seen[g] = true
		}
	}
	out := make([]string, 0, len(seen))
	for g := range seen {
		out = append(out, g)
	}
	sort.Strings(out)
	return out
}

// groupOfProblem maps a problem to the group it names: a configuration key to
// the group that owns it, "group.member" and a bare group name to that group.
// A problem of the stored layer itself can also name a group the registry no
// longer knows.
func groupOfProblem(p config.Problem) string {
	key := p.Key
	if key == "" {
		return ""
	}
	if g, _, ok := reg.GroupOfKey(key); ok {
		return g.Name
	}
	for k := key; k != ""; {
		if g, ok := reg.Lookup(k); ok {
			return g.Name
		}
		i := strings.LastIndex(k, ".")
		if i < 0 {
			break
		}
		k = k[:i]
	}
	if p.Source == config.LayerAPI && reg.NamePattern.MatchString(key) {
		return key
	}
	return ""
}

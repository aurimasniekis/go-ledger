package main

import (
	"context"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The rules commands manage matching rules through a running server's API
// (task X2c, ADR-0072). Reading needs rules:read, every change rules:write.
// Making a rule confirming, changing a confirming rule's expression, priority or
// purpose, enabling it and unarchiving it are sensitive writes: they need the
// root token or a recently authenticated session. A rule only suggests; the
// matching safeguards still decide every confirmation. The expression can hold
// bank-text fragments, so it is shown only by get and never put in an error.

func init() {
	mgmtVerbs["rules"] = map[string]verb{
		"list": {"list [--archived true|false] [--enabled true|false] [--confirming true|false] [--purpose matching] [--name-prefix P] [--limit N] [--cursor C] [--all]   (needs rules:read)", rulesList},
		"get":  {"get <id>   (shows the expression)", rulesGet},
		"create": {"create --name N (--expression E | --expression-file PATH) [--purpose matching] [--confirming true|false] [--priority N] [--enabled true|false]" +
			"   (needs rules:write; a confirming rule needs the root token or a recent sign-in)", rulesCreate},
		"update": {"update <id> [--name N] [--expression E | --expression-file PATH] [--purpose matching] [--confirming true|false] [--priority N] [--enabled true|false] [--version N]" +
			"   (making a rule confirming, or changing, enabling or reprioritising a confirming one, needs the root token or a recent sign-in)", rulesUpdate},
		"archive":   {"archive <id> [--version N]   (kept, no longer evaluated; its suggestions are dropped at the next matching run)", rulesArchive(true)},
		"unarchive": {"unarchive <id> [--version N]   (a confirming rule needs the root token or a recent sign-in)", rulesArchive(false)},
		"delete":    {"delete <id> [--version N]   (its suggestions stay, unattributed)", rulesDelete},
		"evaluate": {"evaluate (--expression E | --expression-file PATH | --rule ID) [--tx-amount A] [--tx-currency C] [--tx-date D] [--tx-status booked|pending] [--tx-description T] [--tx-counterparty T]" +
			" [--occ-commitment N] [--occ-amount A] [--occ-currency C] [--occ-due-date D] [--occ-planned-date D]   (dry run on a sample pair; stores nothing; needs rules:write)", rulesEvaluate},
	}
}

func ruleText(w io.Writer, r *ledgerclient.MatchingRule) {
	kv(w, "id", r.ID, "name", r.Name, "purpose", r.Purpose, "confirming", fmt.Sprint(r.Confirming), "priority", fmt.Sprint(r.Priority),
		"enabled", fmt.Sprint(r.Enabled), "archived", fmt.Sprint(r.Archived), "version", fmt.Sprint(r.Version), "created", r.CreatedAt, "updated", r.UpdatedAt,
		"last run", ruleRunText(r.LastRun), "expression", r.Expression)
}

// ruleRunText describes a rule's last run (ADR-0105) on one line: the
// outcome, when, the rule version it evaluated, the counts and the reasons.
func ruleRunText(lr *ledgerclient.MatchingRuleLastRun) string {
	if lr == nil {
		return "never"
	}
	s := lr.Outcome + " at " + lr.At + " (rule version " + strconv.FormatInt(lr.RuleVersion, 10) + ")"
	if lr.Evaluated != nil && lr.Matched != nil && lr.Errors != nil {
		s += fmt.Sprintf(": matched %d of %d evaluated, %d errors", *lr.Matched, *lr.Evaluated, *lr.Errors)
	}
	if len(lr.Reasons) > 0 {
		s += "; " + strings.Join(lr.Reasons, ", ")
	}
	return s
}

// ruleRunOutcome is the last run's outcome for a list column.
func ruleRunOutcome(lr *ledgerclient.MatchingRuleLastRun) string {
	if lr == nil {
		return "never"
	}
	return lr.Outcome
}

// optBool reads a true or false flag value; an empty value is not given.
func optBool(m *mgmt, cmd, name, v string) (*bool, bool) {
	switch v {
	case "":
		return nil, true
	case "true", "false":
		b := v == "true"
		return &b, true
	}
	say(m.stderr, cmd+": --"+name+" must be true or false")
	return nil, false
}

// expressionArg reads an expression from --expression or --expression-file
// ("-" is standard input). Neither given is ("", false, nil).
func (m *mgmt) expressionArg(cmd, expr, file string, seenExpr bool) (string, bool, int) {
	switch {
	case seenExpr && file != "":
		say(m.stderr, cmd+": use only one of --expression and --expression-file")
		return "", false, 2
	case seenExpr:
		return expr, true, 0
	case file == "":
		return "", false, 0
	}
	var data []byte
	var err error
	if file == "-" {
		data, err = io.ReadAll(io.LimitReader(m.env.stdin(), 4097))
	} else {
		data, err = m.env.readFile(file)
	}
	if err != nil {
		say(m.stderr, "ledger: cannot read the expression file")
		return "", false, 2
	}
	if len(data) > 4096 {
		say(m.stderr, "ledger: the expression file is longer than 4096 bytes")
		return "", false, 2
	}
	return strings.TrimRight(string(data), "\r\n"), true, 0
}

func ruleVersion(ctx context.Context, c *ledgerclient.Client, id string) (int64, error) {
	r, err := c.GetRule(ctx, id)
	if err != nil {
		return 0, err
	}
	return r.Version, nil
}

func rulesList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("rules list")
	var f ledgerclient.RuleFilter
	fs.StringVar(&f.Archived, "archived", "", "")
	fs.StringVar(&f.Enabled, "enabled", "", "")
	fs.StringVar(&f.Confirming, "confirming", "", "")
	fs.StringVar(&f.Purpose, "purpose", "", "")
	fs.StringVar(&f.NamePrefix, "name-prefix", "", "")
	l := addListFlags(fs)
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	for _, b := range []struct{ name, v string }{{"archived", f.Archived}, {"enabled", f.Enabled}, {"confirming", f.Confirming}} {
		if b.v != "" && b.v != "true" && b.v != "false" {
			say(m.stderr, "rules list: --"+b.name+" must be true or false")
			return 2
		}
	}
	return runList(m, fs, nil, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.MatchingRule], error) {
		f.ListOptions = o
		return cl.ListRules(ctx, f)
	}, []string{"ID", "NAME", "PRIORITY", "ENABLED", "CONFIRMING", "ARCHIVED", "VERSION", "LAST RUN"}, func(r ledgerclient.MatchingRule) []any {
		return []any{r.ID, r.Name, r.Priority, r.Enabled, r.Confirming, r.Archived, r.Version, ruleRunOutcome(r.LastRun)}
	})
}

func rulesGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("rules get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		r, err := c.GetRule(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) { ruleText(w, r) })
	})
}

type ruleFlags struct {
	name, expr, file, purpose, confirming, enabled string
	priority                                       int
}

func (rf *ruleFlags) add(fs interface {
	StringVar(*string, string, string, string)
	IntVar(*int, string, int, string)
}) {
	fs.StringVar(&rf.name, "name", "", "")
	fs.StringVar(&rf.expr, "expression", "", "")
	fs.StringVar(&rf.file, "expression-file", "", "")
	fs.StringVar(&rf.purpose, "purpose", "", "")
	fs.StringVar(&rf.confirming, "confirming", "", "")
	fs.StringVar(&rf.enabled, "enabled", "", "")
	fs.IntVar(&rf.priority, "priority", 0, "")
}

// patch builds the members given on the command line.
func (rf *ruleFlags) patch(m *mgmt, cmd string, seen map[string]bool) (ledgerclient.MergePatch, int) {
	p := ledgerclient.MergePatch{}
	if seen["name"] {
		p["name"] = rf.name
	}
	expr, ok, rc := m.expressionArg(cmd, rf.expr, rf.file, seen["expression"])
	if rc != 0 {
		return nil, rc
	}
	if ok {
		p["expression"] = expr
	}
	if seen["purpose"] {
		p["purpose"] = rf.purpose
	}
	for _, b := range []struct{ name, v string }{{"confirming", rf.confirming}, {"enabled", rf.enabled}} {
		if !seen[b.name] {
			continue
		}
		v, ok := optBool(m, cmd, b.name, b.v)
		if !ok || v == nil {
			if v == nil && ok {
				say(m.stderr, cmd+": --"+b.name+" must be true or false")
			}
			return nil, 2
		}
		p[b.name] = *v
	}
	if seen["priority"] {
		p["priority"] = rf.priority
	}
	return p, 0
}

func rulesCreate(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("rules create")
	var rf ruleFlags
	rf.add(fs)
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	p, rc := rf.patch(m, "rules create", visited(fs))
	if rc != 0 {
		return rc
	}
	if strings.TrimSpace(rf.name) == "" {
		say(m.stderr, "rules create: --name is required")
		return 2
	}
	if _, ok := p["expression"]; !ok {
		say(m.stderr, "rules create: --expression or --expression-file is required")
		return 2
	}
	in := ledgerclient.NewMatchingRule{Name: rf.name, Expression: p["expression"].(string), Purpose: rf.purpose}
	if v, ok := p["confirming"].(bool); ok {
		in.Confirming = &v
	}
	if v, ok := p["enabled"].(bool); ok {
		in.Enabled = &v
	}
	if v, ok := p["priority"].(int); ok {
		in.Priority = &v
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		r, err := c.CreateRule(ctx, in)
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) { ruleText(w, r) })
	})
}

func rulesUpdate(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("rules update")
	var rf ruleFlags
	var version int64
	rf.add(fs)
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	p, rc := rf.patch(m, "rules update", visited(fs))
	if rc != 0 {
		return rc
	}
	if len(p) == 0 {
		say(m.stderr, "rules update: nothing to change")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) { return ruleVersion(ctx, c, id) })
		if err != nil {
			return err
		}
		r, err := c.UpdateRule(ctx, id, v, p)
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) { ruleText(w, r) })
	})
}

func rulesArchive(archive bool) func(*mgmt, context.Context, []string) int {
	name := map[bool]string{true: "archive", false: "unarchive"}[archive]
	return func(m *mgmt, _ context.Context, args []string) int {
		fs := m.flags("rules " + name)
		var version int64
		fs.Int64Var(&version, "version", 0, "")
		id, rc := m.parse(fs, args, true)
		if rc != 0 {
			return max(rc, 0)
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			v, err := m.resolveVersion(version, func() (int64, error) { return ruleVersion(ctx, c, id) })
			if err != nil {
				return err
			}
			var r *ledgerclient.MatchingRule
			if archive {
				r, err = c.ArchiveRule(ctx, id, v)
			} else {
				r, err = c.UnarchiveRule(ctx, id, v)
			}
			if err != nil {
				return err
			}
			return m.emit(r, func(w io.Writer) { ruleText(w, r) })
		})
	}
}

func rulesDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("rules delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) { return ruleVersion(ctx, c, id) })
		if err != nil {
			return err
		}
		if err := c.DeleteRule(ctx, id, v); err != nil {
			return err
		}
		return m.emit(map[string]any{"deleted": id}, func(w io.Writer) { _, _ = fmt.Fprintf(w, "deleted %s\n", printable(id)) })
	})
}

func rulesEvaluate(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("rules evaluate")
	var expr, file, ruleID string
	var s ledgerclient.RuleSample
	fs.StringVar(&expr, "expression", "", "")
	fs.StringVar(&file, "expression-file", "", "")
	fs.StringVar(&ruleID, "rule", "", "")
	fs.StringVar(&s.Transaction.Amount, "tx-amount", "", "")
	fs.StringVar(&s.Transaction.Currency, "tx-currency", "", "")
	fs.StringVar(&s.Transaction.Date, "tx-date", "", "")
	fs.StringVar(&s.Transaction.Status, "tx-status", "", "")
	fs.StringVar(&s.Transaction.Description, "tx-description", "", "")
	fs.StringVar(&s.Transaction.Counterparty, "tx-counterparty", "", "")
	fs.StringVar(&s.Occurrence.Commitment, "occ-commitment", "", "")
	fs.StringVar(&s.Occurrence.Amount, "occ-amount", "", "")
	fs.StringVar(&s.Occurrence.Currency, "occ-currency", "", "")
	fs.StringVar(&s.Occurrence.DueDate, "occ-due-date", "", "")
	fs.StringVar(&s.Occurrence.PlannedDate, "occ-planned-date", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	e, ok, rc := m.expressionArg("rules evaluate", expr, file, visited(fs)["expression"])
	if rc != 0 {
		return rc
	}
	if ok == (ruleID != "") {
		say(m.stderr, "rules evaluate: give exactly one of --expression, --expression-file and --rule")
		return 2
	}
	s.Expression = e
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		if ruleID != "" {
			r, err := c.GetRule(ctx, ruleID)
			if err != nil {
				return err
			}
			s.Expression = r.Expression
		}
		out, err := c.EvaluateRule(ctx, s)
		if err != nil {
			return err
		}
		return m.emit(out, func(w io.Writer) {
			_, _ = fmt.Fprintln(w, "matched: "+strconv.FormatBool(out.Matched))
			if out.Error != nil {
				_, _ = fmt.Fprintln(w, "error: "+printable(*out.Error))
			}
			_, _ = fmt.Fprintln(w, "(a dry run: a match only suggests; nothing was stored)")
		})
	})
}

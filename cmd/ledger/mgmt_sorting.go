package main

import (
	"context"
	"fmt"
	"io"
	"strings"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The sorting commands keep the rules that sort payments, run them and the
// assistant over stored transactions and undo what a run did (ADR-0122,
// ADR-0123), through the Management API like every other management command.

func init() {
	fields := "--merchant ID | --words TEXT [--direction in|out] [--from A] [--below A] [--currency C] [--category ID] [--label ID]... [--title T] [--set-merchant ID]"
	mgmtVerbs["sorting-rules"] = map[string]verb{
		"list":      {"list [--merchant ID]... [--category ID]... [--limit N] [--cursor C] [--all]", sortingRulesList},
		"get":       {"get <id>", sortingRulesGet},
		"create":    {"create " + fields + "   (needs sorting:write)", sortingRulesCreate},
		"preview":   {"preview " + fields + "   (what the rule would change; needs sorting:write and banking:read)", sortingRulesPreview},
		"enable":    {"enable <id> [--version N]", sortingRulesEnable(true)},
		"disable":   {"disable <id> [--version N]", sortingRulesEnable(false)},
		"delete":    {"delete <id> [--version N]   (what it gave stays)", sortingRulesDelete},
		"proposals": {"proposals   (rules that earlier choices add up to)", sortingRulesProposals},
	}
	mgmtVerbs["sorting-runs"] = map[string]verb{
		"list":    {"list [--kind rules|assistant] [--limit N] [--cursor C]", sortingRunsList},
		"get":     {"get <id>", sortingRunsGet},
		"changes": {"changes <id> [--limit N] [--cursor C]", sortingRunsChanges},
		"start":   {"start --kind rules|assistant [--rule ID]... [--since YYYY-MM-DD] [--confirm N]   (without --confirm only the count; the assistant sends the transactions to Anthropic)", sortingRunsStart},
		"stop":    {"stop <id>", sortingRunsStop},
		"undo":    {"undo <id> [--transaction ID [--field F]]", sortingRunsUndo},
	}
	mgmtVerbs["assistant"] = map[string]verb{
		"show":      {"show   (on or off and why, what waits, its use)", assistantShow},
		"sends":     {"sends   (what it is sent, and the consent)", assistantSends},
		"revoke":    {"revoke   (take the consent back and stop it; needs the root token)", assistantRevoke},
		"questions": {"questions [--limit N] [--cursor C]", assistantQuestions},
		"answer":    {"answer <transaction-id> --option N   (the first answer is 1)", assistantAnswer},
	}
}

// sortingFields adds the flags of a rule; read them after parsing.
func (m *mgmt) sortingFields(name string) (parse func(args []string) int, read func() ledgerclient.SortingRuleFields) {
	fs := m.flags(name)
	var merchant, words, direction, from, below, currency, category, title, set string
	var labels multi
	fs.StringVar(&merchant, "merchant", "", "")
	fs.StringVar(&words, "words", "", "")
	fs.StringVar(&direction, "direction", "", "")
	fs.StringVar(&from, "from", "", "")
	fs.StringVar(&below, "below", "", "")
	fs.StringVar(&currency, "currency", "", "")
	fs.StringVar(&category, "category", "", "")
	fs.StringVar(&title, "title", "", "")
	fs.StringVar(&set, "set-merchant", "", "")
	fs.Var(&labels, "label", "")
	text := func(s string) *string {
		if s == "" {
			return nil
		}
		return &s
	}
	amount := func(a string) *ledgerclient.Money {
		if a == "" {
			return nil
		}
		return &ledgerclient.Money{Amount: a, Currency: currency}
	}
	return func(args []string) int {
			_, rc := m.parse(fs, args, false)
			return rc
		}, func() ledgerclient.SortingRuleFields {
			return ledgerclient.SortingRuleFields{
				Match: ledgerclient.SortingMatch{MerchantID: text(merchant), Words: text(words), Direction: text(direction), AmountFrom: amount(from), AmountBelow: amount(below)},
				Set:   ledgerclient.SortingSet{CategoryID: text(category), LabelIDs: labels, Title: text(title), MerchantID: text(set)},
			}
		}
}

func sortingWhen(m ledgerclient.SortingMatch, merchant *string) string {
	parts := []string{}
	switch {
	case merchant != nil:
		parts = append(parts, *merchant)
	case m.MerchantID != nil:
		parts = append(parts, *m.MerchantID)
	case m.Words != nil:
		parts = append(parts, fmt.Sprintf("%q", *m.Words))
	}
	if m.Direction != nil {
		parts = append(parts, *m.Direction)
	}
	if m.AmountFrom != nil {
		parts = append(parts, "from "+money(*m.AmountFrom))
	}
	if m.AmountBelow != nil {
		parts = append(parts, "below "+money(*m.AmountBelow))
	}
	return strings.Join(parts, ", ")
}

func sortingGives(s ledgerclient.SortingSet) string {
	var parts []string
	for _, x := range []struct {
		name string
		v    *string
	}{{"category", s.CategoryID}, {"title", s.Title}, {"merchant", s.MerchantID}} {
		if x.v != nil {
			parts = append(parts, x.name+" "+*x.v)
		}
	}
	for _, l := range s.LabelIDs {
		parts = append(parts, "label "+l)
	}
	return strings.Join(parts, ", ")
}

func sortingRulesText(w io.Writer, rules ...ledgerclient.SortingRule) {
	tw := table(w, "ID", "WHEN", "GIVES", "MADE BY", "USED", "ENABLED", "VERSION")
	for _, r := range rules {
		row(tw, r.ID, sortingWhen(r.Match, r.MerchantName), sortingGives(r.Set), r.MadeBy, r.Used, r.Enabled, r.Version)
	}
	_ = tw.Flush()
	if len(rules) == 0 {
		_, _ = fmt.Fprintln(w, "(none)")
	}
}

func sortingRulesList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("sorting-rules list")
	var f ledgerclient.SortingRuleFilter
	var merchants, categories multi
	var all bool
	fs.Var(&merchants, "merchant", "")
	fs.Var(&categories, "category", "")
	fs.IntVar(&f.Limit, "limit", 0, "")
	fs.StringVar(&f.Cursor, "cursor", "", "")
	fs.BoolVar(&all, "all", false, "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	f.MerchantIDs, f.CategoryIDs = merchants, categories
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		var p ledgerclient.Page[ledgerclient.SortingRule]
		var err error
		if all {
			p.Items = []ledgerclient.SortingRule{}
			for r, e := range c.AllSortingRules(ctx, f) {
				if e != nil {
					return e
				}
				p.Items = append(p.Items, r)
			}
		} else if p, err = c.ListSortingRules(ctx, f); err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			sortingRulesText(w, p.Items...)
			moreHint(w, p.NextCursor)
		})
	})
}

func sortingRulesGet(m *mgmt, _ context.Context, args []string) int {
	id, rc := m.parse(m.flags("sorting-rules get"), args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		r, err := c.GetSortingRule(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) { sortingRulesText(w, *r) })
	})
}

func sortingRulesCreate(m *mgmt, _ context.Context, args []string) int {
	parse, read := m.sortingFields("sorting-rules create")
	if rc := parse(args); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		r, err := c.CreateSortingRule(ctx, ledgerclient.NewSortingRule{SortingRuleFields: read()})
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) { sortingRulesText(w, *r) })
	})
}

func sortingRulesPreview(m *mgmt, _ context.Context, args []string) int {
	parse, read := m.sortingFields("sorting-rules preview")
	if rc := parse(args); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		p, err := c.PreviewSortingRules(ctx, []ledgerclient.SortingRuleFields{read()}, nil)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			kv(w, "would change", fmt.Sprint(p.Changes), "fit already", fmt.Sprint(p.Fits), "stay, set by a person", fmt.Sprint(p.Kept), "decided by another rule", fmt.Sprint(p.OtherRule))
			if l := p.Limit; l != nil {
				kv(w, "amount that tells the categories apart", money(l.At))
			}
			tw := table(w, "DATE", "TEXT", "AMOUNT", "CATEGORY NOW", "CATEGORY THEN", "RESULT")
			for _, x := range p.Items {
				row(tw, x.Transaction.Date, x.Transaction.Text, money(x.Transaction.Amount), deref(x.Transaction.CategoryID), deref(x.CategoryID), x.Verdict)
			}
			_ = tw.Flush()
		})
	})
}

func (m *mgmt) sortingRuleVersion(ctx context.Context, c *ledgerclient.Client, id string, version int64) (int64, error) {
	return m.resolveVersion(version, func() (int64, error) {
		r, err := c.GetSortingRule(ctx, id)
		if err != nil {
			return 0, err
		}
		return r.Version, nil
	})
}

func sortingRulesEnable(on bool) func(*mgmt, context.Context, []string) int {
	return func(m *mgmt, _ context.Context, args []string) int {
		name := "disable"
		if on {
			name = "enable"
		}
		fs := m.flags("sorting-rules " + name)
		var version int64
		fs.Int64Var(&version, "version", 0, "")
		id, rc := m.parse(fs, args, true)
		if rc != 0 {
			return max(rc, 0)
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			v, err := m.sortingRuleVersion(ctx, c, id, version)
			if err != nil {
				return err
			}
			r, err := c.UpdateSortingRule(ctx, id, v, ledgerclient.SortingRuleChange{Enabled: &on})
			if err != nil {
				return err
			}
			return m.emit(r, func(w io.Writer) { sortingRulesText(w, *r) })
		})
	}
}

func sortingRulesDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("sorting-rules delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.sortingRuleVersion(ctx, c, id, version)
		if err != nil {
			return err
		}
		if err := c.DeleteSortingRule(ctx, id, v); err != nil {
			return err
		}
		return m.emit(map[string]string{"deleted": id}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "deleted sorting rule "+id) })
	})
}

func sortingRulesProposals(m *mgmt, _ context.Context, args []string) int {
	if _, rc := m.parse(m.flags("sorting-rules proposals"), args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		ps, err := c.ListSortingRuleProposals(ctx)
		if err != nil {
			return err
		}
		return m.emit(ps, func(w io.Writer) {
			tw := table(w, "MERCHANT", "MERCHANT ID", "GIVES", "CHOICES")
			for _, p := range ps {
				row(tw, p.MerchantName, deref(p.Match.MerchantID), sortingGives(p.Set), p.Choices)
			}
			_ = tw.Flush()
		})
	})
}

func sortingRunsText(w io.Writer, runs ...ledgerclient.SortingRun) {
	tw := table(w, "ID", "KIND", "STARTED", "STATE", "REASON", "DONE", "PLANNED", "CHANGED", "UNDONE")
	for _, r := range runs {
		row(tw, r.ID, r.Kind, r.StartedAt, r.State, deref(r.Reason), r.Done, r.Planned, r.Changed, deref(r.UndoneAt))
	}
	_ = tw.Flush()
	if len(runs) == 0 {
		_, _ = fmt.Fprintln(w, "(none)")
	}
}

func sortingRunsList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("sorting-runs list")
	var kind string
	var o ledgerclient.ListOptions
	fs.StringVar(&kind, "kind", "", "")
	fs.IntVar(&o.Limit, "limit", 0, "")
	fs.StringVar(&o.Cursor, "cursor", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		p, err := c.ListSortingRuns(ctx, kind, o)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			sortingRunsText(w, p.Items...)
			moreHint(w, p.NextCursor)
		})
	})
}

func sortingRun(name string, do func(*ledgerclient.Client, context.Context, string) (*ledgerclient.SortingRun, error)) func(*mgmt, context.Context, []string) int {
	return func(m *mgmt, _ context.Context, args []string) int {
		id, rc := m.parse(m.flags("sorting-runs "+name), args, true)
		if rc != 0 {
			return max(rc, 0)
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			r, err := do(c, ctx, id)
			if err != nil {
				return err
			}
			return m.emit(r, func(w io.Writer) { sortingRunsText(w, *r) })
		})
	}
}

var (
	sortingRunsGet  = sortingRun("get", (*ledgerclient.Client).GetSortingRun)
	sortingRunsStop = sortingRun("stop", (*ledgerclient.Client).StopSortingRun)
)

func sortingRunsChanges(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("sorting-runs changes")
	var o ledgerclient.ListOptions
	fs.IntVar(&o.Limit, "limit", 0, "")
	fs.StringVar(&o.Cursor, "cursor", "", "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	values := func(vs []ledgerclient.SortingChangeValue) string {
		var out []string
		for _, v := range vs {
			if v.Name != nil {
				v.Value = *v.Name
			}
			out = append(out, v.Value)
		}
		return strings.Join(out, ", ")
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		p, err := c.ListSortingRunChanges(ctx, id, o)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			tw := table(w, "TRANSACTION", "FIELD", "BEFORE", "AFTER", "FROM", "UNDONE")
			for _, x := range p.Items {
				row(tw, x.TransactionID, x.Field, values(x.Before), values(x.After), x.Source, x.Undone)
			}
			_ = tw.Flush()
			moreHint(w, p.NextCursor)
		})
	})
}

func sortingRunsStart(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("sorting-runs start")
	var s ledgerclient.SortingScope
	var rules multi
	var confirm int
	fs.StringVar(&s.Kind, "kind", "", "")
	fs.StringVar(&s.From, "since", "", "")
	fs.Var(&rules, "rule", "")
	fs.IntVar(&confirm, "confirm", 0, "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	s.RuleIDs = rules
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		if confirm > 0 {
			r, err := c.StartSortingRun(ctx, s, confirm)
			if err != nil {
				return err
			}
			return m.emit(r, func(w io.Writer) { sortingRunsText(w, *r) })
		}
		n, err := c.PreviewSortingRun(ctx, s)
		if err != nil {
			return err
		}
		return m.emit(n, func(w io.Writer) {
			kv(w, "transactions", fmt.Sprint(n.Transactions), "of them today", fmt.Sprint(n.Today))
			if n.Transactions > 0 {
				_, _ = fmt.Fprintf(w, "Nothing was started. Start it with --confirm %d; it never handles more.\n", n.Transactions)
			}
		})
	})
}

func sortingRunsUndo(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("sorting-runs undo")
	var transaction, field string
	fs.StringVar(&transaction, "transaction", "", "")
	fs.StringVar(&field, "field", "", "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		u, err := c.UndoSortingRun(ctx, id, transaction, field)
		if err != nil {
			return err
		}
		return m.emit(u, func(w io.Writer) {
			kv(w, "values restored", fmt.Sprint(u.Restored), "left, changed since", fmt.Sprint(u.Left), "things removed", fmt.Sprint(u.Removed), "things kept, in use", fmt.Sprint(u.Kept))
		})
	})
}

func assistantShow(m *mgmt, _ context.Context, args []string) int {
	if _, rc := m.parse(m.flags("assistant show"), args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		a, err := c.GetAssistant(ctx)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) {
			kv(w, "switched on", fmt.Sprint(a.Enabled), "state", a.Reason, "until", deref(a.Until), "model", a.Model, "credential", a.Credential,
				"API key set", fmt.Sprint(a.KeySet), "token set on the server", fmt.Sprint(a.TokenSet), "program", a.Program.State+" "+deref(a.Program.Version),
				"waiting", fmt.Sprintf("%d new, %d old, %d tried and not settled", a.Waiting.New, a.Waiting.Old, a.Waiting.Tried), "sent today (repeats count)", fmt.Sprintf("%d of %d", a.Usage.Today, a.Usage.DailyLimit),
				"sent this month (repeats count)", fmt.Sprint(a.Usage.Month), "cost this month", fmt.Sprintf("%s of %s USD, as Claude Code reports it; sessions without a report count as their maximum", a.Usage.MonthlyCost, a.Usage.MonthlyCostLimit))
			if a.Run != nil {
				sortingRunsText(w, *a.Run)
			}
		})
	})
}

func assistantTerms(name string, do func(*ledgerclient.Client, context.Context) (*ledgerclient.AssistantTerms, error)) func(*mgmt, context.Context, []string) int {
	return func(m *mgmt, _ context.Context, args []string) int {
		if _, rc := m.parse(m.flags("assistant "+name), args, false); rc != 0 {
			return max(rc, 0)
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			t, err := do(c, ctx)
			if err != nil {
				return err
			}
			return m.emit(t, func(w io.Writer) {
				tw := table(w, "SENT", "BY")
				for _, x := range t.Sends {
					by := "Ledger"
					if x.ByProgram {
						by = "Claude Code"
					}
					row(tw, x.ID, by)
				}
				_ = tw.Flush()
				switch {
				case t.Consent == nil:
					_, _ = fmt.Fprintln(w, "Nobody agreed to this. Agree in the web app: Settings, Assistant.")
				case !t.Covers:
					_, _ = fmt.Fprintln(w, "The consent does not cover this list. Agree again in the web app: Settings, Assistant.")
				default:
					_, _ = fmt.Fprintln(w, "Agreed at "+t.Consent.GrantedAt+".")
				}
			})
		})
	}
}

var (
	assistantSends  = assistantTerms("sends", (*ledgerclient.Client).GetAssistantConsent)
	assistantRevoke = assistantTerms("revoke", (*ledgerclient.Client).RevokeAssistantConsent)
)

func assistantQuestions(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("assistant questions")
	var o ledgerclient.ListOptions
	fs.IntVar(&o.Limit, "limit", 0, "")
	fs.StringVar(&o.Cursor, "cursor", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		p, err := c.ListAssistantQuestions(ctx, o)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			tw := table(w, "TRANSACTION", "DATE", "TEXT", "AMOUNT", "QUESTION", "ANSWERS")
			for _, q := range p.Items {
				var names []string
				for i, x := range q.Options {
					names = append(names, fmt.Sprintf("%d %s", i+1, x.Name))
				}
				row(tw, q.Transaction.ID, q.Transaction.Date, q.Transaction.Text, money(q.Transaction.Amount), q.Question, strings.Join(names, ", "))
			}
			_ = tw.Flush()
			if len(p.Items) == 0 {
				_, _ = fmt.Fprintln(w, "(none)")
			}
			moreHint(w, p.NextCursor)
		})
	})
}

func assistantAnswer(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("assistant answer")
	var option int
	fs.IntVar(&option, "option", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	if option < 1 {
		say(m.stderr, "assistant answer: --option is required: the number of the answer")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		a, err := c.AnswerAssistantQuestion(ctx, id, option-1)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) {
			kv(w, "answer", a.Option.Name)
			if r := a.Remembered; r != nil && r.Rule != nil {
				_, _ = fmt.Fprintln(w, "Ledger made a rule of it for later payments:")
				sortingRulesText(w, *r.Rule)
			}
		})
	})
}

package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// serverName is the name of the in-process tool server; Claude Code calls its
// tools "mcp__ledger__<tool>".
const serverName = "ledger"

const toolPrefix = "mcp__" + serverName + "__"

// ToolNames returns the tools of a session, the whole list (ADR-0122, point 9).
func ToolNames() []string {
	return []string{"find_merchants", "similar_transactions", "open_commitments", "save", "ask_person", "propose_commitment"}
}

const (
	// maxCalls bounds the tool calls of one session, which the number of turns
	// alone does not: one turn can call many tools.
	maxCalls = 100
	// maxRefusals is how often one field may be refused: the first time and
	// once more after a correction.
	maxRefusals = 2
	maxFound    = 10
	maxSimilar  = 5
	maxOpen     = 10
	// maxQuestions keeps the assistant from asking what it should decide.
	maxQuestions = 5
	maxQuestion  = 200
	maxOption    = 40
)

type findIn struct {
	Text string `json:"text" jsonschema:"the shop or company name to look for"`
}

type refIn struct {
	Ref string `json:"ref" jsonschema:"a transaction of the batch, such as t1"`
}

type merchantIn struct {
	ID       string `json:"id,omitempty" jsonschema:"a known merchant, such as m1"`
	Name     string `json:"name,omitempty" jsonschema:"the brand, for a merchant that is not known"`
	Website  string `json:"website,omitempty" jsonschema:"plain host name such as example.com, only when certain"`
	Spelling string `json:"spelling,omitempty" jsonschema:"only with id: how the text writes this shop, copied from the text, when a later payment could not be recognised without it"`
}

type answerIn struct {
	Ref        string      `json:"ref" jsonschema:"a transaction of the batch, such as t1"`
	Title      string      `json:"title,omitempty"`
	Branch     string      `json:"branch,omitempty"`
	Kind       string      `json:"kind,omitempty"`
	Merchant   *merchantIn `json:"merchant,omitempty"`
	Category   string      `json:"category,omitempty" jsonschema:"a category id, such as c1"`
	Labels     []string    `json:"labels,omitempty" jsonschema:"label ids such as l1, or the name of a new label"`
	FeeOf      string      `json:"fee_of,omitempty" jsonschema:"the payment a fee was charged for, such as t2 or x1"`
	Commitment string      `json:"commitment,omitempty" jsonschema:"from open_commitments, such as o1"`
	Unsure     bool        `json:"unsure,omitempty"`
}

type saveIn struct {
	Answers []answerIn `json:"answers"`
}

type refusedOut struct {
	Ref    string `json:"ref"`
	Field  Field  `json:"field,omitempty"`
	Reason string `json:"reason"`
}

type saveOut struct {
	Saved   []string     `json:"saved"`
	Refused []refusedOut `json:"refused,omitempty"`
	Missing []string     `json:"not_answered_yet,omitempty"`
}

type proposeIn struct {
	Refs      []string `json:"refs" jsonschema:"the payments of the series, at least one from the batch"`
	Name      string   `json:"name" jsonschema:"a short name for the commitment"`
	LooksLike string   `json:"looks_like" jsonschema:"subscription, service or contract"`
}

type optionIn struct {
	ID   string `json:"id,omitempty" jsonschema:"a category id, a label id or a kind"`
	Text string `json:"text,omitempty" jsonschema:"only without id: a short answer that changes nothing, such as Private"`
}

type askIn struct {
	Ref      string     `json:"ref" jsonschema:"a transaction of the batch, such as t1"`
	Question string     `json:"question" jsonschema:"one short sentence, answered with one press"`
	Options  []optionIn `json:"options" jsonschema:"2 to 4 answers"`
}

type similarOut struct {
	Ref      string `json:"ref"`
	Date     string `json:"date"`
	Amount   string `json:"amount"`
	Currency string `json:"currency"`
	Text     string `json:"text"`
	Title    string `json:"title,omitempty"`
	Merchant string `json:"merchant,omitempty"`
	Category string `json:"category,omitempty"`
	SetBy    string `json:"set_by,omitempty"`
}

type commitmentOut struct {
	Ref      string `json:"ref"`
	Name     string `json:"name"`
	Amount   string `json:"amount"`
	Currency string `json:"currency"`
	Due      string `json:"due"`
}

// looksLike are the kinds of a proposal (migration 0050).
var looksLike = []string{"subscription", "service", "contract"}

// errDesk is all the assistant learns about a failure inside Ledger.
var errDesk = errors.New("that could not be done now")

// server builds the tool server of one session.
func (s *session) server() *mcp.Server {
	srv := mcp.NewServer(&mcp.Implementation{Name: serverName, Version: "1"}, nil)
	addTool(s, srv, "find_merchants", "Known merchants whose name fits a text, with their usual category.", nil, s.findMerchants)
	addTool(s, srv, "similar_transactions", "Up to 5 earlier transactions with the same shop or words, and who set their category.", nil, s.similar)
	addTool(s, srv, "open_commitments", "Commitments and contracts due near the date of a transaction, in its currency.", nil, s.openCommitments)
	addTool(s, srv, "save", "Save the answers for the batch. Answers are checked; the reply names what was refused and why.", func(sc *jsonschema.Schema) {
		one := 1
		most := MaxBatch
		answers := sc.Properties["answers"]
		answers.MinItems, answers.MaxItems = &one, &most
		// A nil slice is not an answer, so null is not offered.
		answers.Type, answers.Types = "array", nil
		var kinds []any
		for _, k := range s.batch.Kinds {
			kinds = append(kinds, k.Name)
		}
		if item := answers.Items; item != nil && len(kinds) > 0 {
			item.Properties["kind"].Enum = kinds
		}
	}, s.save)
	addTool(s, srv, "ask_person", "Ask the person about one transaction that only they can decide. Save what is certain first.", nil, s.ask)
	addTool(s, srv, "propose_commitment", "Propose a commitment for payments that form a regular series. The person decides.", nil, s.propose)
	return srv
}

// addTool registers a tool whose handler runs only once the start message was
// checked, never after the session was ended, and at most maxCalls times.
func addTool[In, Out any](s *session, srv *mcp.Server, name, description string, schema func(*jsonschema.Schema), h func(context.Context, In) (Out, error)) {
	in, err := jsonschema.For[In](nil)
	if err != nil {
		panic("assistant: schema of " + name + ": " + err.Error()) // the types are constant
	}
	if schema != nil {
		schema(in)
	}
	mcp.AddTool(srv, &mcp.Tool{Name: name, Description: description, InputSchema: in},
		func(ctx context.Context, _ *mcp.CallToolRequest, arg In) (*mcp.CallToolResult, any, error) {
			if err := s.admit(ctx); err != nil {
				return nil, nil, err
			}
			out, err := h(ctx, arg)
			if err != nil {
				return nil, nil, err
			}
			raw, err := json.Marshal(out)
			if err != nil {
				return nil, nil, errDesk
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(raw)}}}, nil, nil
		})
}

func (s *session) transaction(ref string) (Transaction, error) {
	id, ok := s.transactions.id(ref)
	if !ok {
		return Transaction{}, errors.New("this transaction is not in the batch")
	}
	for _, t := range s.batch.Transactions {
		if t.ID == id {
			return t, nil
		}
	}
	return Transaction{}, errors.New("this transaction is not in the batch")
}

func (s *session) deskFailed(what string, err error) error {
	// The error can quote stored text, so only its place is logged.
	s.log.Warn("the assistant's tool failed", "tool", what, "canceled", errors.Is(err, context.Canceled))
	return errDesk
}

func (s *session) findMerchants(ctx context.Context, in findIn) ([]wireMerchant, error) {
	text, why := plainText(cut(in.Text, maxText), maxText)
	if why != "" {
		return nil, fmt.Errorf("text %s", why)
	}
	found, err := s.desk.FindMerchants(ctx, text)
	if err != nil {
		return nil, s.deskFailed("find_merchants", err)
	}
	out := []wireMerchant{}
	for _, m := range found[:min(len(found), maxFound)] {
		out = append(out, s.wireMerchant(m))
	}
	return out, nil
}

func (s *session) similar(ctx context.Context, in refIn) ([]similarOut, error) {
	t, err := s.transaction(in.Ref)
	if err != nil {
		return nil, err
	}
	found, err := s.desk.Similar(ctx, t.ID)
	if err != nil {
		return nil, s.deskFailed("similar_transactions", err)
	}
	out := []similarOut{}
	for _, f := range found[:min(len(found), maxSimilar)] {
		ref := s.transactions.known(f.ID)
		if ref == "" {
			ref = s.others.ref(f.ID)
		}
		s.offer(t.ID, f.ID)
		out = append(out, similarOut{
			Ref: ref, Date: f.Date.String(), Amount: f.Amount.Amount().String(), Currency: f.Amount.Currency().Code(),
			Text: s.bankText(f.Text), Title: CleanText(f.Title), Merchant: CleanText(f.Merchant),
			Category: s.categories.known(f.CategoryID), SetBy: f.SetBy,
		})
	}
	return out, nil
}

func (s *session) openCommitments(ctx context.Context, in refIn) ([]commitmentOut, error) {
	t, err := s.transaction(in.Ref)
	if err != nil {
		return nil, err
	}
	found, err := s.desk.OpenCommitments(ctx, t.ID)
	if err != nil {
		return nil, s.deskFailed("open_commitments", err)
	}
	out := []commitmentOut{}
	for _, c := range found[:min(len(found), maxOpen)] {
		s.offer(t.ID, c.ID)
		out = append(out, commitmentOut{
			Ref: s.commitments.ref(c.ID), Name: CleanText(c.Name), Amount: c.Amount.Amount().String(),
			Currency: c.Amount.Currency().Code(), Due: c.Due.String(),
		})
	}
	return out, nil
}

func (s *session) propose(ctx context.Context, in proposeIn) (map[string]bool, error) {
	name, why := checkTitle(in.Name, maxTitle)
	if why != "" {
		return nil, fmt.Errorf("name %s", why)
	}
	if !slices.Contains(looksLike, in.LooksLike) {
		return nil, errors.New("looks_like must be subscription, service or contract")
	}
	p := Proposal{Name: name, LooksLike: in.LooksLike}
	inBatch := false
	for _, ref := range in.Refs {
		id, ok := s.transactions.id(ref)
		inBatch = inBatch || ok
		if !ok {
			if id, ok = s.others.id(ref); !ok {
				return nil, errors.New("refs may only name transactions you were shown")
			}
		}
		if !slices.Contains(p.TransactionIDs, id) {
			p.TransactionIDs = append(p.TransactionIDs, id)
		}
	}
	if !inBatch {
		return nil, errors.New("refs must name at least one transaction of the batch")
	}
	if slices.Contains(s.batch.Off, FieldCommitment) {
		return nil, errors.New("proposals are switched off by the person")
	}
	if err := s.desk.Propose(ctx, p); err != nil {
		return nil, s.deskFailed("propose_commitment", err)
	}
	return map[string]bool{"proposed": true}, nil
}

// ask stores a question. Every option is something Ledger can do at one press,
// or a text that leaves the transaction as it is.
func (s *session) ask(ctx context.Context, in askIn) (map[string]bool, error) {
	s.saving.Lock()
	defer s.saving.Unlock()
	t, err := s.transaction(in.Ref)
	if err != nil {
		return nil, err
	}
	if s.asked[t.ID] || len(s.asked) >= maxQuestions {
		return nil, errors.New("no more questions about this now; decide, or say unsure")
	}
	text, why := checkTitle(in.Question, maxQuestion)
	if why != "" {
		return nil, fmt.Errorf("question %s", why)
	}
	if len(in.Options) < 2 || len(in.Options) > 4 {
		return nil, errors.New("give 2 to 4 options")
	}
	q := Question{TransactionID: t.ID, Text: text}
	does := false
	for _, o := range in.Options {
		opt, err := s.option(t, o)
		if err != nil {
			return nil, err
		}
		if slices.Contains(q.Options, opt) {
			return nil, errors.New("two options are the same")
		}
		does = does || opt.Text == ""
		q.Options = append(q.Options, opt)
	}
	if !does {
		return nil, errors.New("at least one option must be a category, a label or a kind")
	}
	if err := s.desk.Ask(ctx, q); err != nil {
		return nil, s.deskFailed("ask_person", err)
	}
	s.asked[t.ID] = true
	return map[string]bool{"asked": true}, nil
}

func (s *session) option(t Transaction, o optionIn) (Option, error) {
	var opt Option
	var f Field
	switch {
	case (o.ID == "") == (o.Text == ""):
		return opt, errors.New("an option needs an id or a text")
	case o.Text != "":
		text, why := checkTitle(o.Text, maxOption)
		if why != "" {
			return opt, fmt.Errorf("the text of an option %s", why)
		}
		return Option{Text: text}, nil
	}
	value := o.ID
	if id, ok := s.categories.id(o.ID); ok {
		opt.CategoryID, f, value = id, FieldCategory, id
	} else if id, ok := s.labels.id(o.ID); ok {
		opt.LabelID, f, value = id, FieldLabels, id
	} else if slices.ContainsFunc(s.batch.Kinds, func(k Kind) bool { return k.Name == o.ID && k.fits(t) }) {
		opt.Kind, f = o.ID, FieldKind
	} else {
		return opt, errors.New("an option names no category, label or fitting kind from the data")
	}
	if _, fixed := t.Fixed[f]; fixed || slices.Contains(s.batch.Off, f) {
		return opt, errors.New("an option would change a value that is already decided")
	}
	if slices.Contains(t.Refused[f], value) {
		return opt, errors.New("an option was turned down by the person before")
	}
	return opt, nil
}

// save checks the answers and stores what holds. Calls run one at a time, so
// that the limits on new labels and corrections count right.
func (s *session) save(ctx context.Context, in saveIn) (saveOut, error) {
	s.saving.Lock()
	defer s.saving.Unlock()

	out := saveOut{Saved: []string{}}
	refuse := func(ref string, id string, f Field, reason string) {
		out.Refused = append(out.Refused, refusedOut{Ref: ref, Field: f, Reason: s.countRefusal(id, f, reason)})
	}
	var answers []Answer
	labels, created := s.labelsLeft, maps.Clone(s.created)
	seen := map[string]bool{}
	for _, a := range in.Answers {
		t, err := s.transaction(a.Ref)
		if err != nil {
			// The reference is the assistant's own text: it is not repeated.
			out.Refused = append(out.Refused, refusedOut{Ref: "?", Reason: "an answer names a transaction that is not in the batch"})
			continue
		}
		if seen[t.ID] {
			refuse(a.Ref, t.ID, "", "is answered twice in one call; only the first answer counts")
			continue
		}
		seen[t.ID] = true
		c := &checker{s: s, t: t, labelsLeft: &labels, refuse: func(f Field, reason string) { refuse(a.Ref, t.ID, f, reason) }}
		answers = append(answers, c.check(a))
	}
	if len(answers) > 0 {
		refused, err := s.desk.Save(ctx, answers)
		if err != nil {
			s.created = created // nothing was stored, so nothing was created
			return saveOut{}, s.deskFailed("save", err)
		}
		for _, r := range refused {
			refuse(s.transactions.known(r.TransactionID), r.TransactionID, r.Field, r.Reason)
		}
		s.labelsLeft = labels
	}
	s.mu.Lock()
	for _, a := range answers {
		s.answered[a.TransactionID] = !a.Unsure
		out.Saved = append(out.Saved, s.transactions.known(a.TransactionID))
	}
	for _, t := range s.batch.Transactions {
		if _, ok := s.answered[t.ID]; !ok {
			out.Missing = append(out.Missing, s.transactions.known(t.ID))
		}
	}
	s.mu.Unlock()
	return out, nil
}

// countRefusal ends the exchange about one value after one correction.
func (s *session) countRefusal(id string, f Field, reason string) string {
	key := id + "/" + string(f)
	s.refusals[key]++
	if s.refusals[key] >= maxRefusals {
		return reason + " (leave it out now)"
	}
	return reason
}

// checker checks one answer.
type checker struct {
	s          *session
	t          Transaction
	labelsLeft *int
	refuse     func(Field, string)
}

const (
	whyFixed   = "was set by the person or a rule; leave it out"
	whyRefused = "was turned down by the person before"
	whyOff     = "is switched off by the person; leave it out"
	whyFinal   = "was refused twice; leave it out"
)

// open reports whether the field may be answered at all.
func (c *checker) open(f Field) bool {
	if slices.Contains(c.s.batch.Off, f) {
		c.refuse(f, whyOff)
		return false
	}
	if _, fixed := c.t.Fixed[f]; fixed {
		c.refuse(f, whyFixed)
		return false
	}
	if c.s.refusals[c.t.ID+"/"+string(f)] >= maxRefusals {
		c.refuse(f, whyFinal)
		return false
	}
	return true
}

// turnedDown reports whether the person refused this value before.
func (c *checker) turnedDown(f Field, v string) bool {
	for _, r := range c.t.Refused[f] {
		if r == v || sameText(r, v) {
			c.refuse(f, whyRefused)
			return true
		}
	}
	return false
}

func (c *checker) check(a answerIn) Answer {
	out := Answer{TransactionID: c.t.ID, Unsure: a.Unsure}
	if a.Unsure {
		return out // a guess the assistant itself does not trust is not stored
	}
	for _, x := range []struct {
		f   Field
		in  string
		max int
		to  *string
	}{{FieldTitle, a.Title, maxTitle, &out.Title}, {FieldBranch, a.Branch, maxBranch, &out.Branch}} {
		if x.in == "" || !c.open(x.f) {
			continue
		}
		v, why := checkTitle(x.in, x.max)
		if why != "" {
			c.refuse(x.f, why)
		} else if !c.turnedDown(x.f, v) {
			*x.to = v
		}
	}
	if a.Kind != "" && c.open(FieldKind) {
		out.Kind = c.kind(a.Kind)
	}
	if a.Merchant != nil && *a.Merchant != (merchantIn{}) && c.open(FieldMerchant) {
		c.merchant(*a.Merchant, &out)
	}
	if a.Category != "" && c.open(FieldCategory) {
		if id, ok := c.s.categories.id(a.Category); !ok {
			c.refuse(FieldCategory, "is not a category id from the data")
		} else if !c.turnedDown(FieldCategory, id) {
			out.CategoryID = id
		}
	}
	if len(a.Labels) > 0 && c.open(FieldLabels) {
		c.labels(a.Labels, &out)
	}
	if a.FeeOf != "" && c.open(FieldFeeOf) {
		out.FeeOf = c.feeOf(a.FeeOf)
	}
	if a.Commitment != "" && c.open(FieldCommitment) {
		id, ok := c.s.commitments.id(a.Commitment)
		if !ok || !c.s.offered(c.t.ID, id) {
			c.refuse(FieldCommitment, "is not one that open_commitments gave for this transaction")
		} else if !c.turnedDown(FieldCommitment, id) {
			out.CommitmentID = id
		}
	}
	return out
}

func (c *checker) kind(name string) string {
	for _, k := range c.s.batch.Kinds {
		if k.Name != name {
			continue
		}
		if !k.fits(c.t) {
			c.refuse(FieldKind, "does not fit the direction of the money")
			return ""
		}
		if c.turnedDown(FieldKind, name) {
			return ""
		}
		return name
	}
	c.refuse(FieldKind, "is not one of the kinds in the data")
	return ""
}

func (c *checker) merchant(in merchantIn, out *Answer) {
	if in.ID != "" && in.Name != "" {
		c.refuse(FieldMerchant, "needs an id or a name, not both")
		return
	}
	if in.ID == "" && in.Name == "" {
		c.refuse(FieldMerchant, "needs an id or a name")
		return
	}
	if in.ID != "" {
		id, ok := c.s.merchants.id(in.ID)
		if !ok {
			c.refuse(FieldMerchant, "is not a merchant id you were given")
			return
		}
		if c.turnedDown(FieldMerchant, id) {
			return
		}
		out.MerchantID = id
	} else {
		name, why := checkTitle(in.Name, maxMerchant)
		if why != "" {
			c.refuse(FieldMerchant, why)
			return
		}
		if c.turnedDown(FieldMerchant, name) {
			return
		}
		out.MerchantName = name
	}
	if in.Spelling != "" {
		if s, why := checkSpelling(in.Spelling, c.t.Text); in.ID == "" {
			c.refuse(FieldMerchant, "takes a spelling only with an id")
		} else if why != "" {
			c.refuse(FieldMerchant, "has a spelling that "+why)
		} else {
			out.Spelling = s
		}
	}
	if in.Website != "" && c.open(FieldWebsite) {
		site, why := checkWebsite(in.Website)
		if why != "" {
			c.refuse(FieldWebsite, why)
			return
		}
		out.Website = site
	}
}

func (c *checker) labels(names []string, out *Answer) {
	if len(names) > maxLabels {
		c.refuse(FieldLabels, "are too many: at most 5 for one transaction")
		return
	}
	for _, n := range names {
		id, ok := c.s.labels.id(n)
		if !ok {
			// A name that exists already is that label, not a new one.
			for _, l := range c.s.batch.Labels {
				if sameText(l.Name, n) {
					id, ok = l.ID, true
				}
			}
		}
		if ok {
			if !c.turnedDown(FieldLabels, id) && !slices.Contains(out.LabelIDs, id) {
				out.LabelIDs = append(out.LabelIDs, id)
			}
			continue
		}
		name, why := checkLabel(n)
		if why != "" {
			c.refuse(FieldLabels, why)
			continue
		}
		if c.turnedDown(FieldLabels, name) {
			continue
		}
		key := strings.ToLower(name)
		if !c.s.created[key] {
			if *c.labelsLeft <= 0 {
				c.refuse(FieldLabels, "would create a label, and no more may be created now")
				continue
			}
			*c.labelsLeft--
			c.s.created[key] = true
		}
		if !slices.ContainsFunc(out.NewLabels, func(x string) bool { return sameText(x, name) }) {
			out.NewLabels = append(out.NewLabels, name)
		}
	}
}

// feeOf checks the payment a fee belongs to: one of the batch, or one that
// similar_transactions showed for this fee. The desk checks the account and
// the dates.
func (c *checker) feeOf(ref string) string {
	id, ok := c.s.transactions.id(ref)
	if !ok {
		if id, ok = c.s.others.id(ref); ok {
			ok = c.s.offered(c.t.ID, id)
		}
	}
	switch {
	case !ok:
		c.refuse(FieldFeeOf, "is not a transaction you were shown")
	case id == c.t.ID:
		c.refuse(FieldFeeOf, "is the fee itself")
	case c.turnedDown(FieldFeeOf, id):
	default:
		return id
	}
	return ""
}

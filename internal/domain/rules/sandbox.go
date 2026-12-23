package rules

import (
	"errors"
	"fmt"
	"regexp/syntax"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/expr-lang/expr"
	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/file"
	"github.com/expr-lang/expr/parser"
	"github.com/expr-lang/expr/vm"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// TransactionInput is a bank transaction as an expression sees it as tx.
// Amount is the magnitude as an exact decimal string and Currency its ISO
// 4217 code: compare amounts with decimal_cmp, never as numbers.
type TransactionInput struct {
	Amount       string `expr:"amount"`
	Currency     string `expr:"currency"`
	Date         string `expr:"date"`
	Status       string `expr:"status"`
	Description  string `expr:"description"`
	Counterparty string `expr:"counterparty"`
}

// OccurrenceInput is a commitment occurrence as an expression sees it as occ.
// PlannedDate is empty when the occurrence has no active deferral plan.
type OccurrenceInput struct {
	Commitment  string `expr:"commitment"`
	Amount      string `expr:"amount"`
	Currency    string `expr:"currency"`
	DueDate     string `expr:"due_date"`
	PlannedDate string `expr:"planned_date"`
}

// Input is the whole environment of an expression: the variables tx and occ.
type Input struct {
	Tx  TransactionInput `expr:"tx"`
	Occ OccurrenceInput  `expr:"occ"`
}

// Functions are the only functions an expression may call.
var Functions = []string{"lowercase", "decimal_cmp", "days_between"}

// Operators are the binary operators an expression may use. There is no
// division, power or range operator: integers stay small and no list can be
// built from a range.
var Operators = []string{"and", "or", "&&", "||", "==", "!=", "<", "<=", ">", ">=", "+", "-", "%", "contains", "startsWith", "endsWith", "matches", "in"}

// Program is a compiled, sandboxed expression.
type Program struct{ p *vm.Program }

// CompileError is a structured compile problem: where and what. It never
// carries input data.
type CompileError struct {
	Line, Column int // 1-based; 0 when unknown
	Message      string
}

func (e *CompileError) Error() string {
	if e.Line == 0 {
		return e.Message
	}
	return fmt.Sprintf("%s (line %d, column %d)", e.Message, e.Line, e.Column)
}

// position converts a byte offset of src to a 1-based line and column (in
// characters).
func position(src string, from int) (line, col int) {
	from = max(0, min(from, len(src)))
	line = 1 + strings.Count(src[:from], "\n")
	start := strings.LastIndex(src[:from], "\n") + 1
	return line, utf8.RuneCountInString(src[start:from]) + 1
}

// functionOptions declares the allowlisted functions with their types.
func functionOptions() []expr.Option {
	return []expr.Option{
		expr.Function("lowercase", func(p ...any) (any, error) { return strings.ToLower(p[0].(string)), nil }, new(func(string) string)),
		expr.Function("decimal_cmp", func(p ...any) (any, error) {
			a, err := money.ParseDecimal(p[0].(string))
			if err != nil {
				return nil, errors.New("decimal_cmp: the first argument is not a decimal amount")
			}
			b, err := money.ParseDecimal(p[1].(string))
			if err != nil {
				return nil, errors.New("decimal_cmp: the second argument is not a decimal amount")
			}
			return a.Cmp(b), nil
		}, new(func(string, string) int)),
		expr.Function("days_between", func(p ...any) (any, error) {
			a, err := calendar.ParseDate(p[0].(string))
			if err != nil {
				return nil, errors.New("days_between: the first argument is not a date")
			}
			b, err := calendar.ParseDate(p[1].(string))
			if err != nil {
				return nil, errors.New("days_between: the second argument is not a date")
			}
			return a.DaysUntil(b), nil
		}, new(func(string, string) int)),
	}
}

// Compile parses, checks and compiles src for the sandbox. The expression
// must be a boolean over tx and occ. Besides the type check of expr-lang, it
// enforces an allowlist over the syntax tree: only the variables tx and occ
// (with static member names), string, integer and boolean literals, lists of
// them for "in", the operators of [Operators], not and unary minus, the
// conditional operator and calls of [Functions]. Everything else is refused:
// floating-point literals (money is exact), nil, maps, slices, closures and
// the builtin functions (all, map, filter, ...), variables ($env, let), the
// pointer and chain forms, and a matches pattern that is not a short literal.
func Compile(src string) (*Program, error) {
	if strings.TrimSpace(src) == "" {
		return nil, &CompileError{Message: "expression is required"}
	}
	if len(src) > MaxExpression {
		return nil, &CompileError{Message: fmt.Sprintf("expression must be at most %d bytes", MaxExpression)}
	}
	if !utf8.ValidString(src) {
		return nil, &CompileError{Message: "expression must be valid UTF-8"}
	}
	opts := []expr.Option{expr.Env(Input{}), expr.AsBool(), expr.DisableAllBuiltins(), expr.MaxNodes(MaxNodes)}
	opts = append(opts, functionOptions()...)

	tree, err := parser.Parse(src)
	if err != nil {
		return nil, asCompileError(err)
	}
	if cerr := checkTree(src, tree.Node); cerr != nil {
		return nil, cerr
	}
	p, err := expr.Compile(src, opts...)
	if err != nil {
		return nil, asCompileError(err)
	}
	return &Program{p: p}, nil
}

func asCompileError(err error) *CompileError {
	var fe *file.Error
	if errors.As(err, &fe) {
		return &CompileError{Line: fe.Line, Column: fe.Column + 1, Message: fe.Message}
	}
	return &CompileError{Message: err.Error()}
}

// checkTree walks the syntax tree against the allowlist. callee is true for
// the callee position of a call.
func checkTree(src string, root ast.Node) *CompileError {
	var first *CompileError
	total := 0
	fail := func(loc file.Location, format string, args ...any) *CompileError {
		line, col := position(src, loc.From)
		return &CompileError{Line: line, Column: col, Message: fmt.Sprintf(format, args...)}
	}
	var walk func(n ast.Node, callee bool)
	walk = func(n ast.Node, callee bool) {
		if n == nil || first != nil {
			return
		}
		loc := n.Location()
		switch x := n.(type) {
		case *ast.IdentifierNode:
			switch {
			case callee && slices.Contains(Functions, x.Value):
			case !callee && (x.Value == "tx" || x.Value == "occ"):
			case callee:
				first = fail(loc, "function %s is not allowed; use one of %s", x.Value, strings.Join(Functions, ", "))
			default:
				first = fail(loc, "unknown variable %s; use tx and occ", x.Value)
			}
		case *ast.IntegerNode, *ast.StringNode, *ast.BoolNode, *ast.ConstantNode:
		case *ast.FloatNode:
			first = fail(loc, "floating-point numbers are not allowed; compare amounts with decimal_cmp")
		case *ast.UnaryNode:
			if x.Operator != "not" && x.Operator != "!" && x.Operator != "-" {
				first = fail(loc, "operator %s is not allowed", x.Operator)
				return
			}
			walk(x.Node, false)
		case *ast.BinaryNode:
			if !slices.Contains(Operators, x.Operator) {
				first = fail(loc, "operator %s is not allowed", x.Operator)
				return
			}
			if x.Operator == "matches" {
				s, ok := x.Right.(*ast.StringNode)
				if !ok || len(s.Value) > MaxPattern {
					first = fail(loc, "matches needs a literal pattern of at most %d bytes", MaxPattern)
					return
				}
				n, msg := checkPattern(s.Value)
				if msg != "" {
					first = fail(loc, "%s", msg)
					return
				}
				if total += n; total > MaxPatternProgramTotal {
					first = fail(loc, "the matches patterns together are too complex (at most %d instructions in one expression)", MaxPatternProgramTotal)
					return
				}
			}
			walk(x.Left, false)
			walk(x.Right, false)
		case *ast.MemberNode:
			if _, ok := x.Property.(*ast.StringNode); !ok || x.Optional {
				first = fail(loc, "only static member names such as tx.amount are allowed")
				return
			}
			walk(x.Node, false)
		case *ast.CallNode:
			if _, ok := x.Callee.(*ast.IdentifierNode); !ok {
				first = fail(loc, "only the allowed functions may be called")
				return
			}
			walk(x.Callee, true)
			for _, a := range x.Arguments {
				walk(a, false)
			}
		case *ast.ConditionalNode:
			walk(x.Cond, false)
			walk(x.Exp1, false)
			walk(x.Exp2, false)
		case *ast.ArrayNode:
			for _, e := range x.Nodes {
				walk(e, false)
			}
		case *ast.BuiltinNode:
			first = fail(loc, "function %s is not allowed; use one of %s", x.Name, strings.Join(Functions, ", "))
		case *ast.PredicateNode, *ast.PointerNode:
			first = fail(loc, "closures and loops are not allowed")
		case *ast.NilNode:
			first = fail(loc, "nil is not allowed")
		default:
			first = fail(loc, "this form of expression is not allowed")
		}
	}
	walk(root, false)
	return first
}

// checkPattern refuses a regular expression whose cost is not small: it is
// parsed, simplified (which expands repeats) and compiled, and refused when
// the program has more than [MaxPatternProgram] instructions or any repeat
// count exceeds [MaxPatternRepeat]. It returns the program's size and a
// message, empty when the pattern is acceptable.
func checkPattern(pattern string) (int, string) {
	re, err := syntax.Parse(pattern, syntax.Perl)
	if err != nil {
		return 0, "the matches pattern is not a valid regular expression"
	}
	if repeatTooLarge(re) {
		return 0, fmt.Sprintf("a matches pattern may not repeat more than %d times", MaxPatternRepeat)
	}
	prog, err := syntax.Compile(re.Simplify())
	if err != nil || len(prog.Inst) > MaxPatternProgram {
		return 0, fmt.Sprintf("the matches pattern is too complex (at most %d instructions once repeats are expanded)", MaxPatternProgram)
	}
	return len(prog.Inst), ""
}

func repeatTooLarge(re *syntax.Regexp) bool {
	if re.Op == syntax.OpRepeat && (re.Min > MaxPatternRepeat || re.Max > MaxPatternRepeat) {
		return true
	}
	for _, sub := range re.Sub {
		if repeatTooLarge(sub) {
			return true
		}
	}
	return false
}

// Match runs the program on in and reports whether the rule matches. An
// evaluation error (a function given text that is not a decimal or a date) is
// returned and the caller treats it as no match. Texts longer than [MaxText]
// are cut, and the VM has a small memory budget.
func (p *Program) Match(in Input) (bool, error) {
	in.Tx.Description = truncate(in.Tx.Description)
	in.Tx.Counterparty = truncate(in.Tx.Counterparty)
	in.Occ.Commitment = truncate(in.Occ.Commitment)
	out, err := (&vm.VM{MemoryBudget: MemoryBudget}).Run(p.p, in)
	if err != nil {
		return false, errors.New("rule evaluation failed: " + sanitise(err))
	}
	b, ok := out.(bool)
	if !ok {
		return false, errors.New("rule evaluation did not give true or false")
	}
	return b, nil
}

// functionErrors are the messages of the allowlisted functions' own errors,
// the only text an evaluation error may show: the VM's wrapping of an error
// can quote values, which may be bank text.
var functionErrors = []string{
	"decimal_cmp: the first argument is not a decimal amount",
	"decimal_cmp: the second argument is not a decimal amount",
	"days_between: the first argument is not a date",
	"days_between: the second argument is not a date",
}

func sanitise(err error) string {
	for _, m := range functionErrors {
		if strings.Contains(err.Error(), m) {
			return m
		}
	}
	return "an expression error"
}

func truncate(s string) string {
	if len(s) <= MaxText {
		return s
	}
	s = s[:MaxText]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

// Compiled is an active rule ready to evaluate.
type Compiled struct {
	ID string
	// Version is the stored rule's version that was compiled.
	Version    int64
	Name       string
	Confirming bool
	Priority   int
	Program    *Program
}

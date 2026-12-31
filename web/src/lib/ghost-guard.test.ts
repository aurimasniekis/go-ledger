import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Ghost mode hides every amount and account number in one place, lib/format.ts, and the components built on it. This test
// reads the source and fails where one is put on the screen past them, so a new screen is hidden like the rest.
const SRC = join(import.meta.dirname, '..')

/** Where the raw values are allowed: the one place, and the gallery, which shows invented figures. */
const THE_PLACE = ['lib/format.ts', 'components/money.tsx', 'components/formatted.tsx', 'components/amount-input.tsx', 'routes-design.tsx']
/** The components that hide what they are given. A name added here must do so in Ghost mode. */
const HIDES = ['Money', 'Amount', 'AmountInput', 'AccountHint', 'TextWithAmounts', 'ProgressSplit']
/** Texts that are kept while the person decides, so they are hidden where they are drawn (ChangedElsewhere, TextWithAmounts, the announcer). */
const HIDDEN_WHERE_DRAWN = ['features/commitments/commitment-form.tsx r.amount', 'features/commitments/conflict.ts m.amount', 'features/commitments/conflict.ts m.tolerance']
/** A decimal field that holds no amount: the least confidence of a decision task. */
const NOT_MONEY = ['features/decision-settings/tasks.tsx', 'features/income/percent-input.tsx']

const RAW = /^(amount|tolerance|identifier_hint)$|(Amount|Tolerance)$/

/** The raw values an expression can come to: through ??, ||, &&, a condition, brackets and "!", not through a call. */
function raw(e: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return raw(e.expression)
  if (ts.isConditionalExpression(e)) return [...raw(e.whenTrue), ...raw(e.whenFalse)]
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return raw(e.right)
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return [...raw(e.left), ...raw(e.right)]
    return []
  }
  // `x.amount.trim()` is still the amount.
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ['trim', 'toString', 'replace'].includes(e.expression.name.text)) return raw(e.expression.expression)
  const name = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : ''
  return RAW.test(name) ? [e] : []
}

export function shownRaw(code: string, name = 'x.tsx'): string[] {
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  const say = (n: ts.Node) => out.push(name + ':' + (file.getLineAndCharacterOfPosition(n.getStart()).line + 1) + ' ' + n.getText())
  const visit = (n: ts.Node) => {
    if (ts.isTemplateSpan(n)) raw(n.expression).forEach(say)
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) [n.left, n.right].flatMap(raw).forEach(say)
    if (ts.isJsxExpression(n) && n.expression) {
      if (ts.isJsxAttribute(n.parent)) {
        const tag = n.parent.parent.parent.tagName.getText()
        const attribute = n.parent.name.getText()
        // Another component's own prop is checked where that component shows it; what an element shows is checked here.
        const shows = /^[a-z]/.test(tag) || /^(title|label|value|text|sub|placeholder|alt|aria-.*|data-.*)$/.test(attribute)
        if (shows && !HIDES.includes(tag)) raw(n.expression).forEach(say)
      } else raw(n.expression).forEach(say)
    }
    // A count is never hidden, so no amount may be written as one; and no other formatter may write one.
    if (ts.isCallExpression(n) && /^(formatCount|String)$/.test(n.expression.getText()) && n.arguments.some((a) => /\bamount\b/.test(a.getText()))) say(n)
    if (ts.isPropertyAccessExpression(n) && ['toFixed', 'toLocaleString'].includes(n.name.text) && /amount/i.test(n.expression.getText())) say(n)
    if (ts.isJsxAttribute(n) && n.name.getText() === 'inputMode' && /decimal/.test(n.initializer?.getText() ?? '') && !NOT_MONEY.includes(name)) say(n)
    ts.forEachChild(n, visit)
  }
  visit(file)
  return out
}

const sources = (readdirSync(SRC, { recursive: true }) as string[])
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$|(^|\/)(test|fixtures)[^/]*(\/|\.tsx?$)/.test(f) && !THE_PLACE.includes(f))

describe('no amount is shown past the one place that hides it', () => {
  it('in any source file', () => {
    expect(sources.length).toBeGreaterThan(150)
    const found = sources.flatMap((f) => shownRaw(readFileSync(join(SRC, f), 'utf8'), f))
    expect(found.filter((x) => !HIDDEN_WHERE_DRAWN.includes(x.replace(/:\d+/, '')))).toEqual([])
    // An entry of the list that is gone from the source is taken off it.
    expect(HIDDEN_WHERE_DRAWN.filter((x) => !found.some((y) => y.replace(/:\d+/, '') === x))).toEqual([])
  })

  it.each([
    ['a child', 'const a = <p>{m.amount} {m.currency}</p>'],
    ['a title', 'const a = <p title={m.amount}>x</p>'],
    ['a data- attribute', 'const a = <Row data-amount={i.amount.amount} />'],
    ['a plain field', 'const a = <input value={amount} />'],
    ['a decimal field', 'const a = <Input inputMode="decimal" value={v} />'],
    ['a sentence', 'const a = `paid ${m.amount} ${m.currency}`'],
    ['a joined string', "const a = m.amount.trim() + ' EUR'"],
    ['a choice', "const a = <p>{m ? m.amount : '-'}</p>"],
    ['a count', 'const a = formatCount(Number(m.amount))'],
    ['an account number', 'const a = <p>ending {a.identifier_hint}</p>'],
  ])('finds one in %s', (_, code) => expect(shownRaw(code)).toHaveLength(1))

  it.each([
    ['Money', 'const a = <Money amount={m.amount} currency={m.currency} />'],
    ['formatAmount', 'const a = `${formatAmount(m.amount)} ${m.currency}`'],
    ['AmountInput', 'const a = <AmountInput value={amount} />'],
    ['geometry', 'const a = <span style={{ flexGrow: Number(m.amount) }} />'],
  ])('lets %s pass', (_, code) => expect(shownRaw(code)).toEqual([]))
})

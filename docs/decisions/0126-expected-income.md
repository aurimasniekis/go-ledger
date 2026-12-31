# ADR-0126: Expected income is an object of its own

Status: Proposed (2026-12-31).

## Context

A person wants to say when a salary comes, see it arrive, and see how the money will stand. Ledger records only what
must be paid. Two salaries a month are common, from one payer or from two.

## Decision

1. **An expected income is its own object**, not a kind of commitment: name, amount (`exact` or `about`), currency,
   account, schedule, start, optional end.
2. **Schedule**: a day of the month every 1 to 12 months (31 is the last day), the last working day of the month, or
   every 1 to 52 weeks from the start date. A day on a weekend stays, moves to the Friday before or to the Monday after.
   Working days are Monday to Friday: Ledger has no calendar of public holidays.
3. **A day is what was expected.** It is stored once it is at most 7 days ahead or something was said about it, with its
   amount. An edit changes only days after today that have no arrival and no decision. A changed schedule never expects
   a salary again that a day already stands for: an open day still in its 3 days of waiting is replaced by the new day
   of its period, and a period whose day has arrived, also early, or was decided gets no new day. The period is the
   month, or for weeks at most half a rhythm. If the new day would already be past its days of waiting, the open day
   stays, so that no salary is lost. No day before the income was recorded is ever made. Reads store nothing.
4. **An arrival links a day to a booked incoming bank transaction.** The bank's fact is never changed. A day can have
   several arrivals; a transaction belongs to at most one day. A transfer between the person's own accounts is refused,
   with the reason.
5. **Certain, so linked alone** (all of them): booked, incoming, still reported, not superseded, not an own transfer and
   not a refund; the income's account and currency; at most 3 days from the expected day; the amount equal (`exact`) or
   within 10 % (`about`); the payer the one known for this income (required for `about`; for `exact` only when one is
   known); and it is the only candidate for the day, and the day its only candidate.
6. **Asked** is every other candidate: the same account and currency, at most 7 days away, and either within 25 % of the
   amount or from the known payer with at least 10 % of it. Questions are worked out when read, not stored.
7. **The person's word wins.** They can link, refuse, take back, say "that is all of it" or "it does not come this
   time". Automation never touches a pair the person decided, nor a day they closed. The first link the person confirms
   teaches the payer.
8. **Offers.** Ledger offers a regular income it sees. The offer is worked out when read; only a dismissal is stored.
   Nothing is created without the person. The search is bounded: the latest 200 payments of a payer, at most 4 offers.
9. **A new grant**, `income:read` and `income:write`, for administrators only, like balances. An existing token with
   `commitments:read` does not begin to show salaries.
10. **A salary paid in parts** (added 2026-12-31) is 2 to 4 expected incomes held together. The person gives the whole and,
    for every part but the last, its day and an amount or a percentage; the last part is the rest. The server
    calculates the parts, rounded to the currency's smallest unit, so they always add up to the whole. Every rule above
    applies to a part as to any income; only its terms belong to the salary, which is added, changed and deleted as one. A
    part taken away ends and keeps its past. After a change in the middle of a month, the open days the change gave new terms,
    also those it placed on today or in the days of waiting, come to at most the whole less what the days that were
    there before stand for: what they were expected with, whatever arrived for them, and nothing once they are late. This
    is worked out when read, so it does not matter when the salary was last saved. A day left with nothing is not
    expected. Two to four monthly payments of one payer are offered as one such salary.

## Why

- **Not a commitment kind.** A commitment is money owed: every total, status and alert reads it so. Payment matches
  refuse incoming transactions in Go and in a trigger (migration 0017). An occurrence is unique per month (0011), so
  "every two weeks" cannot exist. The kind list is a `CHECK` on a table many others refer to. Each would need an
  exception, and one forgotten exception shows a salary as a debt.
- **What is reused**: calendar and money types, the rule for which transactions count and which are own transfers
  (`internal/domain/cashflow`), the payer key and series search of proposals, the safeguards of automatic matching,
  alerts, audit, and the evidence snapshot kept when a bank's data is deleted (ADR-0082).
- **Parts are incomes, not lines of one.** A day with two dates and two amounts would need its own matching, lateness, estimate
  and choices. As incomes they have them already, and nothing is counted twice because nothing else is counted: the salary
  has no days and no stored total of its own.
- **Payer as an extra condition.** A name never proves a payment. Here it only makes the test stricter.

## Consequences

- An early or late payment around a public holiday is inside the 3 days, or is asked.
- A wrong automatic link lowers the estimate or leaves it as it was; it never adds money. It is undone in one step.
- An income without an account, or into an account that is not in the balance, is listed and never counted (ADR-0127).
